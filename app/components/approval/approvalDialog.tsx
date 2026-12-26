import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { Check, ShieldCheck, X } from 'lucide-react';
import { Button } from '~/components/ui/button';

type ApprovalDialogProps = {
  source: string;
  taskNumber?: number;
  badge?: string;
  title: string;
  reason?: string;
  children: ReactNode;
  footer?: ReactNode;
  alternative?: ReactNode;
  approveLabel?: string;
  disabled?: boolean;
  onApprove: () => void;
};

export default function ApprovalDialog({
  source,
  taskNumber,
  badge,
  title,
  reason,
  children,
  footer,
  alternative,
  approveLabel = '허용',
  disabled = false,
  onApprove,
}: ApprovalDialogProps) {
  const panel = useRef<HTMLElement>(null);
  const allow = useRef<HTMLButtonElement>(null);
  const { decide } = window.approval;

  useLayoutEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Enter' && event.key !== 'Escape') return;
      if (event.defaultPrevented) return;
      if (
        event.isComposing ||
        event.keyCode === 229 ||
        event.repeat ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey
      ) {
        event.preventDefault();
        return;
      }
      if (event.key === 'Escape') return decide('cancel');
      if (event.target instanceof HTMLSelectElement) return;
      event.preventDefault();
      // Enter 키다운에서 한 번만 처리. Tab으로 이동한 버튼이 있으면 그 버튼을 누름.
      const button = event.target instanceof HTMLButtonElement ? event.target : allow.current;
      button?.click();
    };
    window.addEventListener('keydown', onKey);
    window.approval.show(panel.current!.offsetHeight);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useLayoutEffect(() => {
    allow.current?.focus();
  }, [disabled]);

  return (
    <main
      ref={panel}
      role='alertdialog'
      aria-labelledby='title'
      aria-describedby={footer ? 'details approval-footer' : 'details'}
      className='flex max-h-screen flex-col overflow-hidden rounded-2xl border border-neutral-700 bg-card text-card-foreground select-none'
    >
      <header className='flex shrink-0 items-center gap-2 border-b border-border py-2.5 pr-3 pl-5 [-webkit-app-region:drag]'>
        <ShieldCheck className='size-5 text-primary' />
        <span className='text-sm font-semibold'>
          {source} 승인 요청
          {taskNumber && ` · 위임 #${taskNumber}`}
        </span>
        {badge && (
          <span className='rounded-md bg-primary/10 px-2 py-1 text-xs font-medium text-primary'>
            {badge}
          </span>
        )}
        <Button
          className='ml-auto'
          variant='ghost'
          size='sm'
          aria-label='작업 취소'
          aria-keyshortcuts='Escape'
          title='작업 취소 (Esc)'
          onClick={() => decide('cancel')}
        >
          <kbd className='text-xs text-muted-foreground'>Esc</kbd> <X />
        </Button>
      </header>
      <section className='entries space-y-3.5 px-5 py-5'>
        <div className='space-y-1.5'>
          <h1 id='title' className='text-[17px] leading-6 font-semibold text-foreground'>
            {title}
          </h1>
          {reason && <p className='wrap-anywhere whitespace-pre-wrap'>{reason}</p>}
        </div>
        <div id='details' className='space-y-3.5'>
          {children}
        </div>
      </section>
      <footer className='flex shrink-0 items-center justify-end gap-2 px-5 pb-4 pt-1'>
        {footer && (
          <div id='approval-footer' className='contents'>
            {footer}
          </div>
        )}
        <Button variant='outline' className='min-w-20' onClick={() => decide('decline')}>
          거절
        </Button>
        {alternative}
        <Button
          ref={allow}
          className='min-w-20 font-semibold'
          disabled={disabled}
          aria-keyshortcuts='Enter'
          onClick={onApprove}
        >
          <Check />
          {approveLabel}
          <kbd className='text-xs opacity-70'>Enter</kbd>
        </Button>
      </footer>
    </main>
  );
}
