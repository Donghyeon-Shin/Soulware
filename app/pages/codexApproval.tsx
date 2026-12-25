import { useLayoutEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { Check, FolderClosed, ShieldCheck, X } from 'lucide-react';
import { Button } from '~/components/ui/button';
import { playApprovalSound } from '~/lib/approvalSound';
import { approvalTitles, type CodexApproval } from '~/lib/status/codex';
import '../app.css';

function ApprovalWindow({ request }: { request: CodexApproval }) {
  const panel = useRef<HTMLElement>(null);
  const { decide } = window.codexApproval;

  useLayoutEffect(() => {
    window.codexApproval.show(panel.current!.offsetHeight);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') decide('cancel');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <main
      ref={panel}
      role='alertdialog'
      aria-labelledby='title'
      aria-describedby={request.kind === 'permissions' ? 'details duration' : 'details'}
      className='flex max-h-screen flex-col overflow-hidden rounded-2xl border border-neutral-700 bg-card text-card-foreground select-none'
    >
      <header className='flex shrink-0 items-center gap-2 border-b border-border py-2.5 pr-3 pl-5 [-webkit-app-region:drag]'>
        <ShieldCheck className='size-5 text-primary' />
        <span className='text-sm font-semibold'>
          Codex 승인 요청{request.taskNumber && ` · 위임 #${request.taskNumber}`}
        </span>
        {request.preview && (
          <span className='rounded-md bg-primary/10 px-2 py-1 text-xs font-medium text-primary'>
            미리보기
          </span>
        )}
        <Button
          className='ml-auto'
          variant='ghost'
          size='icon-sm'
          aria-label='작업 취소'
          title='작업 취소 (Esc)'
          onClick={() => decide('cancel')}
        >
          <X />
        </Button>
      </header>
      <section className='entries space-y-3.5 px-5 py-5'>
        <div className='space-y-1.5'>
          <h1 id='title' className='text-[17px] leading-6 font-semibold text-foreground'>
            {approvalTitles[request.kind]}
          </h1>
          {request.reason && <p className='wrap-anywhere whitespace-pre-wrap'>{request.reason}</p>}
        </div>
        <div className='overflow-hidden rounded-lg border border-border bg-background/80'>
          {request.cwd && (
            <div className='flex items-start gap-2 border-b border-border bg-secondary/60 px-3 py-2 text-xs leading-5'>
              <FolderClosed className='mt-0.5 size-4 shrink-0 text-muted-foreground' />
              <span className='wrap-anywhere whitespace-pre-wrap'>{request.cwd}</span>
            </div>
          )}
          <pre
            id='details'
            dir='ltr'
            className='px-3 py-3 font-mono text-[13px] leading-5 wrap-anywhere whitespace-pre-wrap text-foreground'
          >
            {request.details}
          </pre>
        </div>
        {request.preview && (
          <p className='text-xs text-muted-foreground'>미리보기에서는 명령을 실행하지 않아요.</p>
        )}
      </section>
      <footer className='flex shrink-0 items-center justify-end gap-2 px-5 pb-4 pt-1'>
        {request.kind === 'permissions' && (
          <p id='duration' className='mr-auto text-xs text-muted-foreground'>
            이번 작업이 끝날 때까지 유지돼요.
          </p>
        )}
        {request.cancelOnDecline && (
          <p className='mr-auto text-xs text-muted-foreground'>거절하면 이번 작업이 취소돼요.</p>
        )}
        <Button variant='outline' className='min-w-20' onClick={() => decide('decline')}>
          거절
        </Button>
        <Button className='min-w-20 font-semibold' onClick={() => decide('accept')}>
          <Check />
          허용
        </Button>
      </footer>
    </main>
  );
}

const request = await window.codexApproval.read();
createRoot(document.getElementById('root')!).render(<ApprovalWindow request={request} />);
void playApprovalSound().catch(() => console.warn('승인 알림음을 재생하지 못했어요.'));
