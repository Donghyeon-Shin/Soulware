import { contextBridge, ipcRenderer } from 'electron';
import type { ApprovalDecision, CodexLoginStatus } from '../../app/lib/status/codex';
import type { Expression } from '../../app/lib/status/expression';
import type { Mouth } from '../../app/lib/vrm/lipSync';
import type { ScreenAnalysis, ScreenMode } from '../computerUse/analyze';
import type { CaptureTarget, CaptureWindow } from '../computerUse/capture';
import type { InputResult } from '../computerUse/click';
import type { Task, TaskContext, TaskReport } from '../task/types';
import type { LiveAnswer } from './openai';

const windowControls = {
  minimize: () => ipcRenderer.send('window:minimize'),
  close: () => ipcRenderer.send('window:close'),
  getAlwaysAllow: (): Promise<boolean> => ipcRenderer.invoke('approval:get-always-allow'),
  setAlwaysAllow: async (enabled: boolean): Promise<boolean> => {
    if (!navigator.userActivation.isActive || typeof enabled !== 'boolean')
      throw new Error('음성 패널에서 직접 설정해 주세요.');
    return ipcRenderer.invoke('approval:set-always-allow', enabled);
  },
  onToggleVoice(callback: () => void) {
    const listener = () => callback();
    ipcRenderer.on('voice:toggle', listener);
    return () => {
      ipcRenderer.removeListener('voice:toggle', listener);
    };
  },
};

type RegisteredTask = Pick<Task, 'id' | 'number' | 'status'> & { debugContext?: TaskContext };

// GPT-Live 세션 통신
const liveSession = {
  connect: (sdp: string): Promise<LiveAnswer> => ipcRenderer.invoke('live:connect', sdp),
  disconnect: () => ipcRenderer.send('live:disconnect'),
  clearSources: () => ipcRenderer.send('task:clear-sources'),
  // 작업 등록
  registerTask: (delegationId: string, context: TaskContext): Promise<RegisteredTask | undefined> =>
    ipcRenderer.invoke('task:register', delegationId, context),
  analyzeTask: (id: string, lastQuestionId?: string): Promise<TaskReport[] | undefined> =>
    ipcRenderer.invoke('task:analyze', id, lastQuestionId),
  // 작업 업데이트 이벤트 등록
  onTaskUpdate(callback: (report: TaskReport) => void) {
    const listener = (_event: Electron.IpcRendererEvent, report: TaskReport) => callback(report);
    ipcRenderer.on('task:update', listener);
    return () => {
      ipcRenderer.removeListener('task:update', listener);
    };
  },
  onTaskActivity(callback: (activity: string) => void) {
    const listener = (_event: Electron.IpcRendererEvent, activity: string) => callback(activity);
    ipcRenderer.on('task:activity', listener);
    return () => {
      ipcRenderer.removeListener('task:activity', listener);
    };
  },
  // 입 모양
  setMouth: (mouth: Mouth | null) => ipcRenderer.send('live:mouth', mouth),
  // 표정
  setExpression: (expression: Expression) => ipcRenderer.send('live:expression', expression),
};

const codex = {
  checkLogin: (): Promise<CodexLoginStatus> => ipcRenderer.invoke('codex:check-login'),
  previewApproval: (): Promise<ApprovalDecision> => ipcRenderer.invoke('codex:preview-approval'),
};

// 모니터 또는 개별 창 캡처
const windowCapture = {
  previewEffect: (play: boolean): Promise<'done' | 'stopped' | 'busy'> =>
    ipcRenderer.invoke('computer-use:preview', play),
  list: (): Promise<CaptureWindow[]> => ipcRenderer.invoke('capture:list'),
  select: (target: CaptureTarget): Promise<number | false> =>
    ipcRenderer.invoke('capture:select', target),
  finish: (id: number): Promise<void> => ipcRenderer.invoke('capture:finish', id),
  analyze: (
    image: ArrayBuffer,
    question: string,
    mode: ScreenMode = 'describe',
    captureId?: number,
  ): Promise<ScreenAnalysis> =>
    ipcRenderer.invoke('capture:analyze', image, question, mode, captureId),
  runInput: async (
    id: number,
    kind: 'pointer' | 'keyboard', // Computer Use 동작
    windowIndex?: number,
  ): Promise<InputResult> => {
    if (!navigator.userActivation.isActive)
      return { message: '실행하려면 해당 동작 버튼을 직접 눌러 주세요.' };
    if (kind === 'keyboard' && windowIndex !== undefined) {
      return ipcRenderer.invoke('capture:run-input', id, kind, windowIndex);
    }
    return ipcRenderer.invoke('capture:run-input', id, kind);
  },
  cancelAnalysis: () => ipcRenderer.send('capture:cancel-analysis'),
};

if (import.meta.env.DEV) contextBridge.exposeInMainWorld('windowCapture', windowCapture);
contextBridge.exposeInMainWorld('codex', codex);
contextBridge.exposeInMainWorld('windowControls', windowControls);
contextBridge.exposeInMainWorld('liveSession', liveSession);

declare global {
  interface Window {
    codex: typeof codex;
    windowCapture?: typeof windowCapture;
    windowControls: typeof windowControls;
    liveSession: typeof liveSession;
  }
}
