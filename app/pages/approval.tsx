import { createRoot } from 'react-dom/client';
import CloseAppApproval from '~/components/approval/closeAppApproval';
import CodexApproval from '~/components/approval/codexApproval';
import ComputerUseApproval from '~/components/approval/computerUseApproval';
import { playApprovalSound } from '~/lib/approvalSound';
import '../app.css';

const request = await window.approval.read();
createRoot(document.getElementById('root')!).render(
  request.kind === 'computerUse' ? (
    <ComputerUseApproval request={request} />
  ) : request.kind === 'closeApp' ? (
    <CloseAppApproval request={request} />
  ) : (
    <CodexApproval request={request} />
  ),
);
void playApprovalSound().catch(() => console.warn('승인 알림음을 재생하지 못했어요.'));
