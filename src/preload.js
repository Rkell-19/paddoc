const { contextBridge, ipcRenderer, webUtils } = require('electron');
contextBridge.exposeInMainWorld('paddock', {
  do: (name, ...args) => ipcRenderer.invoke('do', name, args),
  onChanged: fn => ipcRenderer.on('changed', () => fn()),
  pathFor: file => webUtils.getPathForFile(file),
});
