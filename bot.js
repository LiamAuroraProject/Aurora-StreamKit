const { Client, GatewayIntentBits, Events } = require('discord.js');
const { joinVoiceChannel, entersState, VoiceConnectionStatus } = require('@discordjs/voice');

// Sigue por los canales de voz al dueño del bot.
// Devuelve una función para desconectar. Si el inicio de sesión falla, lanza un error.
module.exports = async function startBot({ token, store, onStatus }) {
  const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates] });
  let ownerId;
  let connection = null;
  let current = null; // { guildId, channelId }
  let stopped = false;
  let queue = Promise.resolve();

  const destroy = target => {
    if (target && target.state.status !== VoiceConnectionStatus.Destroyed) target.destroy();
  };

  const leave = () => {
    const old = connection;
    connection = null;
    current = null;
    destroy(old);
    store.clear();
  };

  const add = member => {
    if (stopped || !member || member.user.bot) return;
    store.set({
      id: member.id,
      name: member.displayName,
      photo: member.displayAvatarURL({ extension: 'png', size: 256 }),
    });
  };

  // Dónde está el dueño ahora mismo, en cualquiera de los servidores del bot
  const findOwner = () => {
    for (const guild of client.guilds.cache.values()) {
      const channelId = guild.voiceStates.cache.get(ownerId)?.channelId;
      if (channelId) return { guild, channelId };
    }
    return null;
  };

  function watch(conn) {
    conn.on('error', e => console.error('Error de voz:', e.message));

    // Solo se usa el aviso de inicio y fin: no se graba ni se guarda audio
    conn.receiver.speaking.on('start', id => { if (conn === connection) store.speaking(id, true); });
    conn.receiver.speaking.on('end', id => { if (conn === connection) store.speaking(id, false); });

    conn.on(VoiceConnectionStatus.Disconnected, async () => {
      try {
        await Promise.race([
          entersState(conn, VoiceConnectionStatus.Signalling, 5000),
          entersState(conn, VoiceConnectionStatus.Connecting, 5000),
        ]);
      } catch {
        if (stopped || conn !== connection) return;
        leave();
        onStatus('El bot fue desconectado del canal. Cambia de canal o pulsa "Conectar".');
      }
    });
  }

  async function follow(force) {
    if (stopped) return;
    const target = findOwner();
    if (!target) {
      leave();
      return onStatus('Listo. Entra a un canal de voz y el bot te seguirá.');
    }
    const { guild, channelId } = target;
    if (!force && current?.guildId === guild.id && current.channelId === channelId) return;

    const channel = await guild.channels.fetch(channelId);
    if (stopped) return;
    if (!channel.joinable) {
      leave();
      return onStatus(`El bot no puede entrar a "${channel.name}". Revisa sus permisos o si el canal está lleno.`);
    }

    if (current && current.guildId !== guild.id) leave();
    store.clear();
    current = { guildId: guild.id, channelId };
    // En el mismo servidor se reutiliza la conexión y solo cambia de canal
    const next = joinVoiceChannel({
      channelId,
      guildId: guild.id,
      adapterCreator: guild.voiceAdapterCreator,
      selfDeaf: false, // necesario para saber quién habla
      selfMute: true,
    });
    if (next !== connection) {
      connection = next;
      watch(next);
    }

    await entersState(next, VoiceConnectionStatus.Ready, 20000);
    if (stopped || next !== connection) return;

    for (const state of guild.voiceStates.cache.values()) {
      if (state.channelId !== channelId) continue;
      const member = state.member ?? await guild.members.fetch(state.id).catch(() => null);
      // La persona pudo salir mientras se consultaban sus datos
      if (guild.voiceStates.cache.get(state.id)?.channelId === current?.channelId) add(member);
    }
    onStatus(`Siguiéndote: ${channel.name} (${guild.name})`);
  }

  // Los cambios se procesan de uno en uno para que no se crucen
  const sync = (force = false) => {
    queue = queue.then(() => follow(force)).catch(e => {
      if (stopped) return;
      console.error(e);
      leave();
      onStatus(`No se pudo entrar al canal: ${e.message}. Cambia de canal o pulsa "Conectar".`);
    });
    return queue;
  };

  client.on(Events.VoiceStateUpdate, (before, after) => {
    if (stopped || !ownerId) return;
    if (after.id === ownerId) {
      // Silenciarse o transmitir pantalla no cambia de canal
      if (before.channelId !== after.channelId) sync();
    } else if (after.id === client.user.id) {
      // Si alguien arrastra el bot a otro canal, vuelve contigo
      if (current && after.guild.id === current.guildId && after.channelId && after.channelId !== current.channelId) sync(true);
    }
    if (current && after.guild.id === current.guildId) {
      if (after.channelId === current.channelId) add(after.member);
      else if (before.channelId === current.channelId) store.remove(after.id);
    }
  });
  client.on(Events.GuildCreate, () => ownerId && sync());
  client.on(Events.GuildDelete, () => ownerId && sync());

  const stop = async () => {
    if (stopped) return;
    stopped = true;
    leave();
    await client.destroy();
  };

  try {
    const ready = new Promise(resolve => client.once(Events.ClientReady, resolve));
    await client.login(token);
    await ready;
    const { owner } = await client.application.fetch();
    // Si el bot pertenece a un equipo, se sigue al dueño del equipo
    ownerId = owner && 'ownerId' in owner ? owner.ownerId : owner?.id;
    if (!ownerId) throw new Error('No se pudo identificar al dueño del bot');
    sync();
    return { stop };
  } catch (e) {
    await stop();
    throw e;
  }
};
