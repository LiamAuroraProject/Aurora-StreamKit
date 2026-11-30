const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

module.exports = async function startServer({ dataDir, port: PORT = 3000 }) {
const IMG = path.join(dataDir, 'img');
const DB = path.join(dataDir, 'avatares.json');
fs.mkdirSync(IMG, { recursive: true });
let demoTimer = null;

let avatars = {};
const readJson = file => {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { if (e.code !== 'ENOENT') console.error('Archivo dañado:', file, e.message); return null; }
};

const CONFIG = path.join(dataDir, 'opciones.json');
const settings = { jump: true, glow: true, dim: true, mouth: true, names: true, size: 220 };

// Acepta solo opciones conocidas y con valores válidos
function applySettings(input) {
  for (const key of Object.keys(settings)) {
    const v = input?.[key];
    if (key === 'size') { if (Number.isInteger(v) && v >= 80 && v <= 600) settings.size = v; }
    else if (typeof v === 'boolean') settings[key] = v;
  }
}
function load() {
  avatars = readJson(DB) || {};
  applySettings(readJson(CONFIG));
}
load();

const users = new Map(); // id -> { id, name, photo, speaking }
const clients = new Set();

const state = () => [...users.values()].map(u => ({ ...u, avatar: avatars[u.id] || {} }));
const message = () => `data: ${JSON.stringify({ demo: !!demoTimer, settings, users: state() })}\n\n`;
const broadcast = () => { const m = message(); for (const c of clients) c.write(m); };

const store = {
  set(user) { users.set(user.id, { speaking: false, ...users.get(user.id), ...user }); broadcast(); },
  remove(id) { if (users.delete(id)) broadcast(); },
  clear() { users.clear(); broadcast(); },
  speaking(id, value) {
    const u = users.get(id);
    if (u && u.speaking !== value) { u.speaking = value; broadcast(); }
  },
};

const TYPES = { png: 'image/png', gif: 'image/gif', webp: 'image/webp', jpg: 'image/jpeg' };

function detect(b) {
  if (b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'png';
  if (/^GIF8[79]a/.test(b.toString('latin1', 0, 6))) return 'gif';
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  return null;
}

function send(res, code, body, type = 'text/plain; charset=utf-8') {
  res.writeHead(code, { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
  res.end(body);
}

const server = http.createServer((req, res) => {
  // Solo se aceptan peticiones dirigidas a este mismo PC
  if (![`localhost:${PORT}`, `127.0.0.1:${PORT}`].includes(req.headers.host)) return send(res, 403, 'Prohibido');
  const { pathname } = new URL(req.url, 'http://localhost');

  if (req.method === 'GET' && (pathname === '/' || pathname === '/overlay')) {
    const file = pathname === '/' ? 'panel.html' : 'overlay.html';
    return send(res, 200, fs.readFileSync(path.join(__dirname, 'public', file)), 'text/html; charset=utf-8');
  }

  if (req.method === 'GET' && pathname === '/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
    res.write(message());
    clients.add(res);
    return req.on('close', () => clients.delete(res));
  }

  const img = pathname.match(/^\/img\/(\d+-(?:idle|talk)\.(png|gif|webp|jpg))$/);
  if (req.method === 'GET' && img) {
    return fs.readFile(path.join(IMG, img[1]), (err, data) =>
      err ? send(res, 404, 'No existe') : send(res, 200, data, TYPES[img[2]]));
  }

  if (pathname === '/api/settings' && req.method === 'POST') {
    if (req.headers['x-panel'] !== '1') return send(res, 403, 'Prohibido');
    let body = '';
    req.on('data', c => { body += c; if (body.length > 1000) req.destroy(); });
    return req.on('end', () => {
      let input;
      try { input = JSON.parse(body); } catch { return send(res, 400, 'Datos no válidos'); }
      applySettings(input);
      fs.writeFileSync(CONFIG, JSON.stringify(settings, null, 2));
      broadcast();
      send(res, 200, 'ok');
    });
  }

  const api = pathname.match(/^\/api\/avatar\/(\d{1,25})\/(idle|talk)$/);
  if (api && (req.method === 'POST' || req.method === 'DELETE')) {
    // La cabecera propia impide que otra página web modifique tus avatares
    if (req.headers['x-panel'] !== '1') return send(res, 403, 'Prohibido');
    const [, id, kind] = api;
    const save = () => {
      const old = avatars[id]?.[kind];
      if (old) fs.rmSync(path.join(IMG, path.basename(old.split('?')[0])), { force: true });
      return () => { fs.writeFileSync(DB, JSON.stringify(avatars, null, 2)); broadcast(); };
    };
    if (req.method === 'DELETE') {
      const commit = save();
      if (avatars[id]) delete avatars[id][kind];
      commit();
      return send(res, 200, 'ok');
    }
    const chunks = [];
    let size = 0;
    req.on('data', c => {
      size += c.length;
      if (size <= 8e6) chunks.push(c);
    });
    return req.on('end', () => {
      if (size > 8e6) return send(res, 413, 'La imagen supera 8 MB');
      const body = Buffer.concat(chunks);
      const ext = detect(body);
      if (!ext) return send(res, 415, 'Usa una imagen PNG, GIF, WEBP o JPG');
      const commit = save();
      const name = `${id}-${kind}.${ext}`;
      fs.writeFileSync(path.join(IMG, name), body);
      (avatars[id] ||= {})[kind] = `/img/${name}?v=${Date.now()}`;
      commit();
      send(res, 200, 'ok');
    });
  }

  send(res, 404, 'No existe');
});

function setDemo(on) {
  if (on === !!demoTimer) return;
  clearInterval(demoTimer);
  demoTimer = null;
  users.clear();
  if (on) {
    ['Ana', 'Beto', 'Caro'].forEach((name, i) => users.set(String(i + 1), { id: String(i + 1), name, photo: '', speaking: false }));
    demoTimer = setInterval(() => {
      const turn = Math.floor(Math.random() * 4); // 0 = nadie habla
      for (let i = 1; i <= 3; i++) store.speaking(String(i), i === turn);
    }, 1500);
  }
  broadcast();
}

await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(PORT, '127.0.0.1', resolve);
});

return {
  url: `http://localhost:${PORT}`,
  store,
  setDemo,
  reload() { load(); broadcast(); },
};
};
