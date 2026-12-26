import { FolderClosed } from 'lucide-react';
import { approvalTitles, type CodexApproval as Request } from '~/lib/status/codex';
import ApprovalDialog from './approvalDialog';

export default function CodexApproval({ request }: { request: Request }) {
  const { kind, taskNumber, reason, preview, cwd, details, cancelOnDecline } = request;
  return (
    <ApprovalDialog
      source='Codex'
      taskNumber={taskNumber}
      badge={preview ? '미리보기' : undefined}
      title={approvalTitles[kind]}
      reason={reason}
      onApprove={() => window.approval.decide('accept')}
      footer={
        <>
          {kind === 'permissions' && (
            <p className='mr-auto text-xs text-muted-foreground'>
              이번 작업이 끝날 때까지 유지돼요.
            </p>
          )}
          {cancelOnDecline && (
            <p className='mr-auto text-xs text-muted-foreground'>거절하면 이번 작업이 취소돼요.</p>
          )}
        </>
      }
    >
      <div className='overflow-hidden rounded-lg border border-border bg-background/80'>
        {cwd && (
          <div className='flex items-start gap-2 border-b border-border bg-secondary/60 px-3 py-2 text-xs leading-5'>
            <FolderClosed className='mt-0.5 size-4 shrink-0 text-muted-foreground' />
            <span className='wrap-anywhere whitespace-pre-wrap'>{cwd}</span>
          </div>
        )}
        <pre
          dir='ltr'
          className='px-3 py-3 font-mono text-[13px] leading-5 wrap-anywhere whitespace-pre-wrap text-foreground'
        >
          {details}
        </pre>
      </div>
      {preview && (
        <p className='text-xs text-muted-foreground'>미리보기에서는 명령을 실행하지 않아요.</p>
      )}
    </ApprovalDialog>
  );
}
