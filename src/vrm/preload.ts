import { contextBridge, ipcRenderer } from 'electron';

// 모델을 불러오는 동안에도 마지막 커서 위치를 유지한다.
let position: Electron.Point | undefined;
ipcRenderer.on('vrm:cursor', (_event, point: Electron.Point) => {
  position = point;
});

const vrmCursor = {
  getPosition: () => position,
  onMove(callback: (point: Electron.Point) => void) {
    if (position) callback(position);
    const listener = (_event: Electron.IpcRendererEvent, point: Electron.Point) => callback(point);
    ipcRenderer.on('vrm:cursor', listener);
    return () => {
      ipcRenderer.removeListener('vrm:cursor', listener);
    };
  },
  setRingTarget: (target: Electron.Point | 'cursor' | null) =>
    ipcRenderer.send('vrm:ring-target', target),
};

const vrmWindow = {
  setControlsActive: (active: boolean) => ipcRenderer.send('vrm:controls', active),
  scale: (
    action: 'current' | 'larger' | 'smaller' | 'reset',
  ): Promise<Electron.Size & { percent: number }> => ipcRenderer.invoke('vrm:scale', action),
};

contextBridge.exposeInMainWorld('vrmCursor', vrmCursor);
contextBridge.exposeInMainWorld('vrmWindow', vrmWindow);

declare global {
  interface Window {
    vrmCursor: typeof vrmCursor;
    vrmWindow: typeof vrmWindow;
  }
}
