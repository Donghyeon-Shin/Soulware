import { contextBridge, ipcRenderer } from 'electron';
import type { ApprovalDecision, CodexApproval } from '../../app/lib/status/codex';
import type {
  CloseApproval,
  ScreenApproval,
  ScreenDecision,
} from '../../app/lib/status/computerUse';

// 이 창에 배정된 요청만 읽고 답할 수 있게 구현
const approval = {
  read: (): Promise<CodexApproval | ScreenApproval | CloseApproval> =>
    ipcRenderer.invoke('approval:read'),
  show: (height: number) => ipcRenderer.send('approval:show', height),
  decide(decision: ApprovalDecision | ScreenDecision) {
    // Esc는 사용자 활성화를 만들지 않는다. 허용은 이 창에서 직접 누른 경우에만 전달한다.
    if (decision !== 'cancel' && !navigator.userActivation.isActive) return;
    ipcRenderer.send('approval:decide', decision);
  },
};

contextBridge.exposeInMainWorld('approval', approval);

declare global {
  interface Window {
    approval: typeof approval;
  }
}
