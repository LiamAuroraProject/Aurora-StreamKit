const { Client, GatewayIntentBits, Events } = require('discord.js');
const { joinVoiceChannel, entersState, VoiceConnectionStatus } = require('@discordjs/voice');

// Devuelve una función para desconectar. Si algo falla al conectar, lanza un error.
module.exports = async function startBot({ token, guildId, channelId, store, onLost }) {
  const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates] });
  let connection;
  let stopped = false;

  const stop = async () => {
    if (stopped) return;
    stopped = true;
    if (connection && connection.state.status !== VoiceConnectionStatus.Destroyed) connection.destroy();
    await client.destroy();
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

  client.on(Events.VoiceStateUpdate, (before, after) => {
    if (stopped || after.guild.id !== guildId) return;
    if (after.channelId === channelId) add(after.member);
    else if (before.channelId === channelId) store.remove(after.id);
  });

  try {
    const ready = new Promise(resolve => client.once(Events.ClientReady, resolve));
    await client.login(token);
    await ready;

    const guild = await client.guilds.fetch(guildId);
    const channel = await guild.channels.fetch(channelId);
    if (!channel?.isVoiceBased()) throw new Error('Ese ID no es de un canal de voz');

    connection = joinVoiceChannel({
      channelId,
      guildId,
      adapterCreator: guild.voiceAdapterCreator,
      selfDeaf: false, // necesario para saber quién habla
      selfMute: true,
    });
    connection.on('error', e => console.error('Error de voz:', e.message));

    // Solo se usa el aviso de inicio y fin: no se graba ni se guarda audio
    connection.receiver.speaking.on('start', id => store.speaking(id, true));
    connection.receiver.speaking.on('end', id => store.speaking(id, false));

    connection.on(VoiceConnectionStatus.Disconnected, async () => {
      try {
        await Promise.race([
          entersState(connection, VoiceConnectionStatus.Signalling, 5000),
          entersState(connection, VoiceConnectionStatus.Connecting, 5000),
        ]);
      } catch {
        if (stopped) return;
        await stop();
        onLost();
      }
    });

    await entersState(connection, VoiceConnectionStatus.Ready, 20000);
    channel.members.forEach(add);
    return { stop, channelName: channel.name };
  } catch (e) {
    await stop();
    throw e;
  }
};
