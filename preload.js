const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  getConfig: () => ipcRenderer.invoke('config:get'),
  connect: data => ipcRenderer.invoke('bot:connect', data),
  connectDiscord: data => ipcRenderer.invoke('discord:connect', data),
  disconnect: () => ipcRenderer.invoke('bot:disconnect'),
  importProject: () => ipcRenderer.invoke('project:import'),
  onStatus: callback => ipcRenderer.on('status', (_e, status) => callback(status)),
});
