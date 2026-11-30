const fs = require('node:fs');
const path = require('node:path');
const { app, dialog } = require('electron');

const SIX_HOURS = 6 * 60 * 60 * 1000;

// Descarga en segundo plano y nunca reinicia sin permiso (para no cortar un stream)
module.exports = function setupUpdater({ getWindow, beforeInstall }) {
  // app-update.yml solo existe en las versiones publicadas desde GitHub
  if (!app.isPackaged || !fs.existsSync(path.join(process.resourcesPath, 'app-update.yml'))) {
    return () => dialog.showMessageBox({ message: 'Esta copia no tiene actualizaciones automáticas.' });
  }
  const { autoUpdater } = require('electron-updater');
  let manual = false;
  let ready = null;

  const offer = async () => {
    const { response } = await dialog.showMessageBox(getWindow(), {
      type: 'info', buttons: ['Después', 'Reiniciar y actualizar'], defaultId: 0, cancelId: 0,
      message: `La versión ${ready} está lista.`,
      detail: 'Si estás en stream, elige "Después". Se instalará cuando cierres la app desde la bandeja (Salir).',
    });
    if (response === 1) {
      beforeInstall();
      autoUpdater.quitAndInstall();
    }
  };

  autoUpdater.on('update-downloaded', info => { ready = info.version; manual = false; offer(); });
  autoUpdater.on('update-not-available', () => {
    if (manual) dialog.showMessageBox({ message: `Ya tienes la última versión (${app.getVersion()}).` });
    manual = false;
  });
  autoUpdater.on('error', e => {
    console.error('Actualización:', e.message);
    if (manual) dialog.showMessageBox({ type: 'warning', message: 'No se pudo buscar o descargar la actualización.', detail: e.message.slice(0, 300) });
    manual = false;
  });

  const check = () => autoUpdater.checkForUpdates().catch(() => {}); // el error ya llega al evento
  check();
  setInterval(check, SIX_HOURS);

  return () => {
    if (ready) return offer();
    manual = true;
    check();
  };
};
