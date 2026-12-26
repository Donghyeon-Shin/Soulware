import type { CloseApproval } from '~/lib/status/computerUse';
import ApprovalDialog from './approvalDialog';

export default function CloseAppApproval({ request }: { request: CloseApproval }) {
  return (
    <ApprovalDialog
      source='Computer Use'
      taskNumber={request.taskNumber}
      title='이 앱을 종료할까요?'
      approveLabel='종료 허용'
      onApprove={() => window.approval.decide('accept')}
    >
      <p className='wrap-anywhere'>
        <strong>{request.appName}</strong> 앱에 정상 종료를 요청해요.
      </p>
      <p className='text-sm text-muted-foreground'>
        저장 여부를 묻는 창이 뜨면 직접 선택해 주세요.
      </p>
    </ApprovalDialog>
  );
}
