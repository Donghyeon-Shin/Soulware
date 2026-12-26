import { contextBridge, ipcRenderer } from 'electron';
import type { InputEffect } from './effect';

// 오버레이는 표시할 정보만 받고 화면 캡처나 입력을 요청할 수 없음.
const computerUseEffect = {
  onChange(callback: (effect: InputEffect) => void) {
    const listener = (_event: Electron.IpcRendererEvent, effect: InputEffect) => callback(effect);
    ipcRenderer.on('computer-use:effect', listener);
    return () => {
      ipcRenderer.removeListener('computer-use:effect', listener);
    };
  },
};

contextBridge.exposeInMainWorld('computerUseEffect', computerUseEffect);
declare global {
  interface Window {
    computerUseEffect: typeof computerUseEffect;
  }
}
