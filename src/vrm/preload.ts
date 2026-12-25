import { contextBridge, ipcRenderer } from 'electron';

// 모델을 불러오는 동안에도 마지막 커서 위치를 유지한다.
let position: Electron.Point | undefined;
ipcRenderer.on('vrm:cursor', (_event, point: Electron.Point) => {
  position = point;
});

const vrmCursor = {
  getPosition: () => position,
  setRingTarget: (target: Electron.Point | 'cursor' | null) =>
    ipcRenderer.send('vrm:ring-target', target),
};
contextBridge.exposeInMainWorld('vrmCursor', vrmCursor);

declare global {
  interface Window {
    vrmCursor: typeof vrmCursor;
  }
}
