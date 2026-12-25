import { contextBridge, ipcRenderer } from 'electron';

const windowControls = {
  minimize: () => ipcRenderer.send('window:minimize'),
  close: () => ipcRenderer.send('window:close'),
};

contextBridge.exposeInMainWorld('windowControls', windowControls);

declare global {
  interface Window {
    windowControls: typeof windowControls;
  }
}
