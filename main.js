const { app, BrowserWindow, Tray, Menu, ipcMain, safeStorage, dialog, nativeImage, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { parseEnv } = require('node:util');
const startServer = require('./server');
const startBot = require('./bot');
const startRpc = require('./rpc');
const setupUpdater = require('./updater');

const PORT = 3000;
let win, tray, server, bot, retry;
let quitting = false;
let status = { text: 'Modo demo. Conecta tu Discord para empezar.', busy: false };
let config = { mode: '', clientId: '', rpcTokens: '', token: '', autoConnect: false };
let sessionToken = ''; // se usa si el sistema no permite cifrar
let sessionRpc = null;

const dataDir = () => path.join(app.getPath('userData'), 'data');
const configFile = () => path.join(app.getPath('userData'), 'config.json');
const icon = () => path.join(__dirname, 'build', 'icon.png');

function setStatus(text, busy = false) {
  status = { text, busy, online: !!bot, paused: !config.autoConnect && isConfigured() };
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
// Permiso de acceso a tu Discord, también cifrado
const rpcTokens = {
  save(set) {
    sessionRpc = set;
    config.rpcTokens = safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(JSON.stringify(set)).toString('base64') : '';
    saveConfig();
  },
  load() {
    if (sessionRpc) return sessionRpc;
    if (!config.rpcTokens) return null;
    try { return JSON.parse(safeStorage.decryptString(Buffer.from(config.rpcTokens, 'base64'))); }
    catch { return null; }
  },
};
const isConfigured = () => (config.mode === 'rpc' ? !!config.clientId : !!getToken());
const publicConfig = () => ({ version: app.getVersion(), status: { ...status, online: !!bot, paused: !config.autoConnect && isConfigured() }, mode: config.mode, clientId: config.clientId, hasToken: !!getToken() });

async function disconnect() {
  clearTimeout(retry);
  const current = bot;
  bot = null;
  if (current) await current.stop();
}

// interactive: solo es verdadero cuando la persona pulsa un botón
async function connect(interactive = false) {
  const useRpc = config.mode === 'rpc';
  const token = useRpc ? '' : getToken();
  if (useRpc && !/^\d{15,25}$/.test(config.clientId)) return setStatus('Escribe el Application ID (solo números).');
  if (!useRpc && !token) return setStatus('Pega el token de tu bot.');
  setStatus(useRpc ? 'Conectando con tu Discord…' : 'Conectando el bot…', true);
  await disconnect();
  // En modo real nunca se muestran los usuarios de prueba en el stream
  server.setDemo(false);
  config.autoConnect = true;
  saveConfig();
  const report = text => setStatus(text, status.busy);
  try {
    if (useRpc) {
      bot = await startRpc({
        clientId: config.clientId, store: server.store, tokens: rpcTokens, interactive, onStatus: report,
        onClose: () => {
          bot = null;
          setStatus('Se cerró Discord. Reconectando en 10 segundos…');
          retry = setTimeout(connect, 10000);
        },
      });
    } else {
      bot = await startBot({ token, store: server.store, onStatus: text => setStatus(text) });
    }
    setStatus(status.text);
  } catch (e) {
    if (e.code === 'TokenInvalid') return setStatus('El token no es válido. Pega uno nuevo.');
    // Los errores de permisos no se reintentan: abrirían avisos una y otra vez
    if (['NEEDS_AUTH', 'OAUTH', 'RPC'].includes(e.code) || interactive) return setStatus(`No se pudo conectar: ${e.message}`);
    setStatus(`No se pudo conectar: ${e.message}. Se reintentará en 30 segundos.`);
    retry = setTimeout(connect, 30000);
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
    if (env.DISCORD_TOKEN) { setToken(env.DISCORD_TOKEN); config.mode = 'bot'; }
    saveConfig();
  }
  setStatus('Datos importados. Pulsa "Conectar".');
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
    // Quien ya usaba el bot lo conserva hasta que conecte su Discord
    if (!config.mode && config.token) config.mode = 'bot';
    try { server = await startServer({ dataDir: dataDir(), port: PORT }); }
    catch (e) {
      dialog.showErrorBox('Aurora StreamKit', e.code === 'EADDRINUSE'
        ? `El puerto ${PORT} está ocupado. Cierra la versión anterior (la ventana negra) y vuelve a abrir la app.`
        : e.message);
      return app.quit();
    }
    // Los usuarios de prueba solo aparecen antes de configurar el token
    server.setDemo(!isConfigured());
    if (isConfigured() && !config.autoConnect) status.text = 'En pausa. Pulsa "Reanudar" para volver a seguirte.';
    session.defaultSession.setPermissionRequestHandler((_w, permission, callback) => callback(permission === 'clipboard-sanitized-write'));

    handle('config:get', () => {});
    handle('discord:connect', async data => {
      if (status.busy) return;
      const clientId = String(data?.clientId || '').trim();
      if (clientId !== config.clientId) { sessionRpc = null; config.rpcTokens = ''; }
      config.mode = 'rpc';
      config.clientId = clientId;
      saveConfig();
      await connect(true);
    });
    handle('bot:connect', async data => {
      if (status.busy) return;
      const token = String(data?.token || '').trim();
      if (token) setToken(token);
      config.mode = 'bot';
      saveConfig();
      await connect(true);
    });
    handle('bot:disconnect', async () => {
      if (status.busy) return;
      await disconnect();
      config.autoConnect = false;
      saveConfig();
      server.setDemo(false);
      server.store.clear();
      setStatus('En pausa. No se te seguirá hasta que pulses "Reanudar".');
    });
    handle('project:import', async () => { if (!status.busy) await importProject(); });

    Menu.setApplicationMenu(null);
    win = new BrowserWindow({
      width: 1120, height: 820, minWidth: 760, minHeight: 600, title: 'Aurora StreamKit', icon: icon(), backgroundColor: '#0d1230',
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
