const { contextBridge, ipcRenderer } = require('electron');

ipcRenderer.on('agenmobi:video', (event, data) => {
  window.postMessage({ type: 'agenmobi-video', ...data }, '*', event.ports);
});

contextBridge.exposeInMainWorld('agenmobi', {
  invoke: (name, payload) => ipcRenderer.invoke('agenmobi:invoke', name, payload),
  onState: listener => {
    const callback = (_event, state) => listener(state);
    ipcRenderer.on('agenmobi:state', callback);
    return () => ipcRenderer.removeListener('agenmobi:state', callback);
  },
});
