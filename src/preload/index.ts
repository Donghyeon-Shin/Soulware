import { contextBridge, ipcRenderer } from 'electron';
import type { LiveAnswer } from '../main/openai';

const windowControls = {
  minimize: () => ipcRenderer.send('window:minimize'),
  close: () => ipcRenderer.send('window:close'),
  onToggleVoice(callback: () => void) {
    const listener = () => callback();
    ipcRenderer.on('voice:toggle', listener);
    return () => {
      ipcRenderer.removeListener('voice:toggle', listener);
    };
  },
};

// GPT-Live 세션 통신
const liveSession = {
  connect: (sdp: string): Promise<LiveAnswer> => ipcRenderer.invoke('live:connect', sdp),
  cancel: () => ipcRenderer.send('live:cancel'),
};

contextBridge.exposeInMainWorld('windowControls', windowControls);
contextBridge.exposeInMainWorld('liveSession', liveSession);

declare global {
  interface Window {
    windowControls: typeof windowControls;
    liveSession: typeof liveSession;
  }
}
