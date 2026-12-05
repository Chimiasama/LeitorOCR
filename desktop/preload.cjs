const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('leitorocrVision', {
  settings: () => ipcRenderer.invoke('vision:settings'),
  chooseFolder: () => ipcRenderer.invoke('vision:choose-folder'),
  setCpu: (cpu) => ipcRenderer.invoke('vision:set-cpu', cpu),
  recognize: (dataUrl, segment, language, review, watermark) => ipcRenderer.invoke('vision:recognize', dataUrl, segment, language, review, watermark),
  verifyText: (dataUrl) => ipcRenderer.invoke('vision:verify-text', dataUrl),
  analyze: (task, source, translation) => ipcRenderer.invoke('vision:analyze', task, source, translation),
  stop: () => ipcRenderer.invoke('vision:stop'),
});
