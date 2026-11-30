// Conexión con el Discord de escritorio del propio usuario (RPC local), sin bot.
const net = require('node:net');
const path = require('node:path');
const crypto = require('node:crypto');

const OP = { HANDSHAKE: 0, FRAME: 1, CLOSE: 2, PING: 3, PONG: 4 };
const SCOPES = ['rpc', 'rpc.voice.read', 'identify'];
const REDIRECT_URI = 'http://localhost';
const CHANNEL_EVENTS = ['VOICE_STATE_CREATE', 'VOICE_STATE_UPDATE', 'VOICE_STATE_DELETE', 'SPEAKING_START', 'SPEAKING_STOP'];

function pipePaths() {
  const env = process.env;
  const dir = env.XDG_RUNTIME_DIR || env.TMPDIR || env.TMP || env.TEMP || '/tmp';
  return Array.from({ length: 10 }, (_, i) =>
    process.platform === 'win32' ? `\\\\?\\pipe\\discord-ipc-${i}` : path.join(dir, `discord-ipc-${i}`));
}

async function openPipe() {
  for (const file of pipePaths()) {
    const socket = await new Promise(resolve => {
      const s = net.createConnection(file);
      s.once('connect', () => resolve(s));
      s.once('error', () => resolve(null));
    });
    if (socket) return socket;
  }
  throw Object.assign(new Error('Abre Discord en este PC (la app de escritorio, no la del navegador)'), { code: 'NO_DISCORD' });
}

async function requestToken(params) {
  const res = await fetch('https://discord.com/api/oauth2/token', {
    method: 'POST',
    body: new URLSearchParams(params),
    signal: AbortSignal.timeout(15000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    throw Object.assign(new Error(`Discord rechazó el acceso: ${data.error_description || data.error || res.status}`), { code: 'OAUTH', status: res.status });
  }
  return { access: data.access_token, refresh: data.refresh_token };
}

// interactive: permite mostrar la ventana de autorización de Discord
module.exports = async function startRpc({ clientId, store, onStatus, onClose, tokens, interactive }) {
  const socket = await openPipe();
  const pending = new Map();
  let buffer = Buffer.alloc(0);
  let stopped = false;
  let current = null;
  let queue = Promise.resolve();
  let onReady, onFail;
  const ready = new Promise((resolve, reject) => { onReady = resolve; onFail = reject; });
  ready.catch(() => {});

  const write = (op, data) => {
    const body = Buffer.from(JSON.stringify(data));
    const header = Buffer.alloc(8);
    header.writeUInt32LE(op, 0);
    header.writeUInt32LE(body.length, 4);
    socket.write(Buffer.concat([header, body]));
  };

  const request = (cmd, args = {}, evt, timeout = 15000) => new Promise((resolve, reject) => {
    if (socket.destroyed) return reject(new Error('Se perdió la conexión con Discord'));
    const nonce = crypto.randomUUID();
    const timer = setTimeout(() => { pending.delete(nonce); reject(new Error(`Discord no respondió (${cmd})`)); }, timeout);
    pending.set(nonce, { resolve, reject, timer });
    write(OP.FRAME, { cmd, args, evt, nonce });
  });

  const fail = error => {
    for (const p of pending.values()) { clearTimeout(p.timer); p.reject(error); }
    pending.clear();
    onFail(error);
  };

  const add = state => {
    const user = state?.user;
    if (!user || user.bot) return;
    store.set({
      id: user.id,
      name: state.nick || user.global_name || user.username,
      photo: user.avatar
        ? `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png?size=256`
        : 'https://cdn.discordapp.com/embed/avatars/0.png',
    });
  };

  async function follow() {
    if (stopped) return;
    const channel = await request('GET_SELECTED_VOICE_CHANNEL');
    if ((channel?.id || null) !== current) {
      if (current) {
        for (const evt of CHANNEL_EVENTS) await request('UNSUBSCRIBE', { channel_id: current }, evt).catch(() => {});
      }
      current = channel?.id || null;
      store.clear();
      if (current) {
        for (const evt of CHANNEL_EVENTS) await request('SUBSCRIBE', { channel_id: current }, evt);
        // Se vuelve a consultar para no perder cambios ocurridos al suscribirse
        const fresh = await request('GET_SELECTED_VOICE_CHANNEL');
        if (fresh?.id === current) fresh.voice_states?.forEach(add);
      }
    }
    onStatus(current ? `Siguiéndote: ${channel.name || 'llamada'}` : 'Listo. Entra a un canal de voz.');
  }

  const sync = () => {
    queue = queue.then(follow).catch(e => {
      if (stopped || socket.destroyed) return;
      current = null;
      store.clear();
      onStatus(`No se pudo leer el canal: ${e.message}`);
    });
  };

  function dispatch(evt, data) {
    if (evt === 'READY') return onReady();
    if (evt === 'VOICE_CHANNEL_SELECT') return sync();
    if (!current) return;
    if (evt === 'VOICE_STATE_CREATE' || evt === 'VOICE_STATE_UPDATE') add(data);
    else if (evt === 'VOICE_STATE_DELETE') store.remove(data.user.id);
    else if (evt === 'SPEAKING_START') store.speaking(data.user_id, true);
    else if (evt === 'SPEAKING_STOP') store.speaking(data.user_id, false);
  }

  function receive(op, message) {
    if (op === OP.PING) return write(OP.PONG, message);
    if (op === OP.CLOSE) {
      fail(new Error(`Discord cerró la conexión: ${message.message || message.code}`));
      return socket.destroy();
    }
    const waiting = message.nonce && pending.get(message.nonce);
    if (waiting) {
      pending.delete(message.nonce);
      clearTimeout(waiting.timer);
      if (message.evt === 'ERROR') {
        waiting.reject(Object.assign(new Error(`${message.data?.message} (código ${message.data?.code})`), { code: 'RPC' }));
      } else waiting.resolve(message.data);
    } else if (message.cmd === 'DISPATCH') dispatch(message.evt, message.data);
  }

  socket.on('data', chunk => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 8) {
      const length = buffer.readUInt32LE(4);
      if (length > 4e6) return socket.destroy();
      if (buffer.length < 8 + length) break;
      const op = buffer.readUInt32LE(0);
      const body = buffer.subarray(8, 8 + length);
      buffer = buffer.subarray(8 + length);
      try { receive(op, JSON.parse(body)); } catch (e) { console.error('Mensaje de Discord no válido:', e.message); }
    }
  });
  socket.on('error', e => console.error('RPC:', e.message));
  let connected = false;
  socket.on('close', () => {
    fail(new Error('Se perdió la conexión con Discord'));
    if (!stopped && connected) { store.clear(); onClose(); }
  });

  const stop = async () => {
    stopped = true;
    socket.destroy();
    store.clear();
  };

  const authenticate = async set => {
    await request('AUTHENTICATE', { access_token: set.access });
    tokens.save(set);
  };

  async function login() {
    const saved = tokens.load();
    if (saved) {
      try { return await authenticate(saved); }
      catch (e) {
        if (e.code !== 'RPC') throw e;
        if (saved.refresh) {
          try {
            return await authenticate(await requestToken({ client_id: clientId, grant_type: 'refresh_token', refresh_token: saved.refresh }));
          } catch (err) {
            if (err.code !== 'OAUTH' && err.code !== 'RPC') throw err;
          }
        }
      }
    }
    if (!interactive) throw Object.assign(new Error('Pulsa "Conectar con Discord" para autorizar de nuevo'), { code: 'NEEDS_AUTH' });
    onStatus('Mira tu Discord y pulsa "Autorizar".');
    const verifier = crypto.randomBytes(48).toString('base64url');
    const { code } = await request('AUTHORIZE', {
      client_id: clientId,
      response_type: 'code',
      scopes: SCOPES,
      code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
    }, undefined, 120000);
    await authenticate(await requestToken({
      client_id: clientId, grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: REDIRECT_URI,
    }));
  }

  try {
    write(OP.HANDSHAKE, { v: 1, client_id: clientId });
    const timer = setTimeout(() => onFail(new Error('Discord no respondió')), 15000);
    await ready.finally(() => clearTimeout(timer));
    await login();
    await request('SUBSCRIBE', {}, 'VOICE_CHANNEL_SELECT');
    connected = true;
    sync();
    return { stop };
  } catch (e) {
    await stop();
    throw e;
  }
};
