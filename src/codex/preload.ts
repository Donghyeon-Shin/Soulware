import { contextBridge, ipcRenderer } from 'electron';
import type { ApprovalDecision, CodexApproval } from '../../app/lib/status/codex';

// 이 창에 배정된 요청만 읽고 답할 수 있게 구현
const codexApproval = {
  read: (): Promise<CodexApproval> => ipcRenderer.invoke('approval:read'),
  show: (height: number) => ipcRenderer.send('approval:show', height),
  decide: (decision: ApprovalDecision) => ipcRenderer.send('approval:decide', decision),
};

contextBridge.exposeInMainWorld('codexApproval', codexApproval);

declare global {
  interface Window {
    codexApproval: typeof codexApproval;
  }
}
