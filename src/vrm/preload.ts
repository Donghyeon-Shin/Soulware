import { contextBridge, ipcRenderer } from 'electron';
import type { PoseState } from '../../app/lib/status/avatar';
import { defaultExpression, type Expression } from '../../app/lib/status/expression';
import type { Mouth } from '../../app/lib/vrm/lipSync';

let pose: PoseState['pose'] = 'idle';
ipcRenderer.on('vrm:pose', (_event, value: PoseState['pose']) => {
  pose = value;
});

// 가리키는 동안에도 작업 자세를 갱신해 두고, 끝나면 최신 자세로 돌아간다.
let target: Electron.Point | null = null;
ipcRenderer.on('vrm:pointing-target', (_event, value: Electron.Point | null) => {
  target = value;
});

let expression: Expression = defaultExpression;
let expressionUntil = 0;
ipcRenderer.on('vrm:expression', (_event, value: Expression) => {
  expression = value;
  expressionUntil = performance.now() + 1800;
});

let mouth: Mouth | undefined;
let lastMouthAt = 0;
ipcRenderer.on('vrm:mouth', (_event, value: Mouth | null) => {
  mouth = value?.volume ? value : undefined;
  lastMouthAt = performance.now();
  // 말이 이어지면 현재 표정을 조금 연장한다. 이미 끝난 감정은 되살리지 않는다.
  if (mouth && lastMouthAt < expressionUntil) {
    expressionUntil = Math.max(expressionUntil, lastMouthAt + 600);
  }
});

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
  getPose: (): Pick<PoseState, 'pose' | 'target'> =>
    target ? { pose: 'pointing', target } : { pose },
  // 새 반응이 없으면 잠시 후 기본 표정으로 돌아간다.
  getExpression: () => (performance.now() < expressionUntil ? expression : defaultExpression),
  // 음성 패널이 새로고침되거나 응답을 멈춰도 입이 열린 채 남지 않도록 한다.
  getMouth: () => (performance.now() - lastMouthAt < 180 ? mouth : undefined),
  setControlsActive: (active: boolean) => ipcRenderer.send('vrm:controls', active),
  togglePanel: () => ipcRenderer.send('vrm:panel', 'toggle'),
  onPanelVisibility(callback: (visible: boolean) => void) {
    const listener = (_event: Electron.IpcRendererEvent, visible: boolean) => callback(visible);
    ipcRenderer.on('vrm:panel-visible', listener);
    ipcRenderer.send('vrm:panel', 'current');
    return () => {
      ipcRenderer.removeListener('vrm:panel-visible', listener);
    };
  },
  scale: (
    action: 'current' | 'larger' | 'smaller' | 'reset',
  ): Promise<Electron.Size & { percent: number }> => ipcRenderer.invoke('vrm:scale', action),
  finishScale: (width: number, height: number) =>
    ipcRenderer.send('vrm:scale-finished', width, height),
};

contextBridge.exposeInMainWorld('vrmCursor', vrmCursor);
contextBridge.exposeInMainWorld('vrmWindow', vrmWindow);

declare global {
  interface Window {
    vrmCursor: typeof vrmCursor;
    vrmWindow: typeof vrmWindow;
  }
}
