const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('m0', {
  ready: () => ipcRenderer.invoke('m0:ready'),
  status: () => ipcRenderer.invoke('m0:status'),
  tap: point => ipcRenderer.invoke('m0:tap', point),
  paste: text => ipcRenderer.invoke('m0:paste', text),
  screenshot: () => ipcRenderer.invoke('m0:screenshot'),
  push: () => ipcRenderer.invoke('m0:push'),
  grant: () => ipcRenderer.invoke('m0:grant'),
  takeover: () => ipcRenderer.invoke('m0:takeover'),
  resync: () => ipcRenderer.invoke('m0:resync'),
  check: result => ipcRenderer.invoke('m0:check', result),
});

ipcRenderer.on('m0:video', (event) => {
  window.postMessage({ type: 'agenmobi-video' }, '*', event.ports);
});
