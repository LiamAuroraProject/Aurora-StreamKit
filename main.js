const { app, BrowserWindow, Tray, Menu, ipcMain, safeStorage, dialog, nativeImage, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { parseEnv } = require('node:util');
const startServer = require('./server');
const startBot = require('./bot');
const setupUpdater = require('./updater');

const PORT = 3000;
let win, tray, server, bot;
let quitting = false;
let status = { text: 'Modo demo. Completa los datos para conectar con Discord.', busy: false };
let config = { guildId: '', channelId: '', token: '', autoConnect: false };
let sessionToken = ''; // se usa si el sistema no permite cifrar

const dataDir = () => path.join(app.getPath('userData'), 'data');
const configFile = () => path.join(app.getPath('userData'), 'config.json');
const icon = () => path.join(__dirname, 'build', 'icon.png');

function setStatus(text, busy = false) {
  status = { text, busy };
  if (win && !win.isDestroyed()) win.webContents.send('status', status);
}

function loadConfig() {
  try { Object.assign(config, JSON.parse(fs.readFileSync(configFile(), 'utf8'))); }
  catch (e) { if (e.code !== 'ENOENT') console.error(e.message); }
}
const saveConfig = () => fs.writeFileSync(configFile(), JSON.stringify(config, null, 2));

// El token se guarda cifrado; nunca se devuelve a la ventana
function setToken(token) {
  sessionToken = token;
  config.token = safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(token).toString('base64') : '';
}
function getToken() {
  if (sessionToken) return sessionToken;
  if (!config.token) return '';
  try { return safeStorage.decryptString(Buffer.from(config.token, 'base64')); }
  catch { return ''; }
}
const publicConfig = () => ({ guildId: config.guildId, channelId: config.channelId, hasToken: !!getToken(), status });

async function disconnect() {
  const current = bot;
  bot = null;
  if (current) await current.stop();
}

async function connect() {
  const token = getToken();
  if (!token || !/^\d{15,25}$/.test(config.guildId) || !/^\d{15,25}$/.test(config.channelId)) {
    return setStatus('Revisa el token y los dos ID (solo números).');
  }
  setStatus('Conectando con Discord…', true);
  await disconnect();
  server.setDemo(false);
  try {
    bot = await startBot({
      token, guildId: config.guildId, channelId: config.channelId, store: server.store,
      onLost: () => { bot = null; setStatus('El bot salió del canal de voz. Pulsa "Guardar y conectar".'); },
    });
    config.autoConnect = true;
    saveConfig();
    const warning = config.token ? '' : ' (El token no se pudo guardar de forma segura.)';
    setStatus(`Conectado al canal: ${bot.channelName}${warning}`);
  } catch (e) {
    server.setDemo(true);
    setStatus(`No se pudo conectar: ${e.message}`);
  }
}

// Trae avatares, opciones y .env de la versión anterior
async function importProject() {
  const result = await dialog.showOpenDialog(win, { title: 'Elige la carpeta "avatares-voz" anterior', properties: ['openDirectory'] });
  if (result.canceled) return;
  const folder = result.filePaths[0];
  const oldData = path.join(folder, 'data');
  const envFile = path.join(folder, '.env');
  if (!fs.existsSync(oldData) && !fs.existsSync(envFile)) return setStatus('En esa carpeta no hay datos para importar.');
  if (fs.existsSync(oldData)) {
    const { response } = await dialog.showMessageBox(win, {
      type: 'question', buttons: ['Cancelar', 'Importar'], defaultId: 0, cancelId: 0,
      message: 'Se reemplazarán los avatares y opciones que coincidan. ¿Continuar?',
    });
    if (response !== 1) return;
    fs.cpSync(oldData, dataDir(), { recursive: true });
    server.reload();
  }
  if (fs.existsSync(envFile)) {
    const env = parseEnv(fs.readFileSync(envFile, 'utf8'));
    if (env.DISCORD_TOKEN) setToken(env.DISCORD_TOKEN);
    if (env.GUILD_ID) config.guildId = env.GUILD_ID;
    if (env.CHANNEL_ID) config.channelId = env.CHANNEL_ID;
    saveConfig();
  }
  setStatus('Datos importados. Pulsa "Guardar y conectar".');
}

// Solo la ventana del panel puede usar estas funciones
function handle(channel, fn) {
  ipcMain.handle(channel, async (event, data) => {
    if (event.sender !== win?.webContents || event.senderFrame.url !== `${server.url}/`) throw new Error('No permitido');
    await fn(data);
    return publicConfig();
  });
}

function showWindow() {
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => win && showWindow());
  app.on('before-quit', () => { quitting = true; });
  app.on('will-quit', () => { disconnect().catch(() => {}); });

  app.whenReady().then(async () => {
    loadConfig();
    try { server = await startServer({ dataDir: dataDir(), port: PORT }); }
    catch (e) {
      dialog.showErrorBox('Aurora StreamKit', e.code === 'EADDRINUSE'
        ? `El puerto ${PORT} está ocupado. Cierra la versión anterior (la ventana negra) y vuelve a abrir la app.`
        : e.message);
      return app.quit();
    }
    server.setDemo(true);
    session.defaultSession.setPermissionRequestHandler((_w, _p, callback) => callback(false));

    handle('config:get', () => {});
    handle('bot:connect', async data => {
      if (status.busy) return;
      const token = String(data?.token || '').trim();
      if (token) setToken(token);
      config.guildId = String(data?.guildId || '').trim();
      config.channelId = String(data?.channelId || '').trim();
      saveConfig();
      await connect();
    });
    handle('bot:disconnect', async () => {
      if (status.busy) return;
      await disconnect();
      config.autoConnect = false;
      saveConfig();
      server.setDemo(true);
      setStatus('Desconectado. Estás en modo demo.');
    });
    handle('project:import', async () => { if (!status.busy) await importProject(); });

    Menu.setApplicationMenu(null);
    win = new BrowserWindow({
      width: 860, height: 900, title: 'Aurora StreamKit', icon: icon(), backgroundColor: '#17181c',
      webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false },
    });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', e => e.preventDefault());

    // Cerrar la ventana la deja en la bandeja para no cortar el stream
    tray = new Tray(nativeImage.createFromPath(icon()).resize({ width: 16, height: 16 }));
    tray.setToolTip('Aurora StreamKit');
    const checkUpdates = setupUpdater({ getWindow: () => { showWindow(); return win; }, beforeInstall: () => { quitting = true; } });
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Abrir', click: showWindow },
      { label: `Versión ${app.getVersion()}`, enabled: false },
      { label: 'Buscar actualizaciones', click: () => checkUpdates() },
      { label: 'Salir', click: () => app.quit() },
    ]));
    tray.on('click', showWindow);
    win.on('close', e => { if (!quitting) { e.preventDefault(); win.hide(); } });

    await win.loadURL(`${server.url}/`);
    if (config.autoConnect) connect();
  });
}
