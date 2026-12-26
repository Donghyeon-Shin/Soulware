import { useEffect, useRef, useState } from 'react';
import { Settings2, ShieldCheck } from 'lucide-react';
import { Button } from '~/components/ui/button';

export default function ApprovalSettings() {
  const [enabled, setEnabled] = useState<boolean>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const toggle = useRef<HTMLButtonElement>(null);

  // 패널을 다시 열어도 Main에서 확인한 값만 표시한다.
  async function syncSetting(next?: boolean) {
    setPending(true);
    try {
      const value =
        next === undefined
          ? await window.windowControls.getAlwaysAllow()
          : await window.windowControls.setAlwaysAllow(next);
      if (typeof value !== 'boolean') throw new Error();
      setEnabled(value);
      setError(next !== undefined && next !== value ? '설정을 변경하지 못했어요.' : '');
    } catch {
      setEnabled(undefined);
      setError('승인 설정을 확인하지 못했어요.');
    } finally {
      setPending(false);
    }
  }

  useEffect(() => {
    void syncSetting();
  }, []);

  return (
    <>
      <Button
        variant='ghost'
        size='sm'
        popoverTarget='approval-settings'
        title='작업 승인 설정'
        aria-label={enabled ? '작업 승인 설정, 항상 허용 켜짐' : '작업 승인 설정'}
        className='min-w-10.5 gap-1.5 text-xs font-semibold data-[enabled=true]:bg-primary/10 data-[enabled=true]:text-primary data-[enabled=true]:hover:bg-primary/20'
        data-enabled={enabled}
      >
        <Settings2 className='size-4.5' />
        {enabled && '항상 허용'}
        {enabled === undefined && error && <span className='text-destructive'>확인 필요</span>}
      </Button>
      <section
        id='approval-settings'
        popover='auto'
        aria-label='작업 승인 설정'
        onToggle={(event) => {
          if (event.newState === 'open') toggle.current?.focus();
        }}
        className='fixed top-12 right-3 bottom-auto left-auto m-0 w-82 rounded-xl border border-border bg-card p-4 text-card-foreground shadow-2xl [-webkit-app-region:no-drag]'
      >
        <div className='mb-3 flex items-center gap-2 text-xs font-semibold text-primary'>
          <ShieldCheck className='size-4' /> Computer Use · Codex
        </div>
        <button
          ref={toggle}
          type='button'
          role='switch'
          aria-checked={enabled === true}
          aria-describedby='approval-description'
          aria-disabled={pending || enabled === undefined}
          onClick={() => {
            if (!pending && enabled !== undefined) void syncSetting(!enabled);
          }}
          className='group w-full justify-between rounded-sm font-semibold text-foreground aria-disabled:cursor-default aria-disabled:opacity-60'
        >
          항상 허용
          <span className='flex h-5.5 w-10 items-center rounded-full bg-neutral-600 px-0.75 transition-colors group-aria-checked:bg-primary'>
            <span className='size-4 rounded-full bg-white transition-transform group-aria-checked:translate-x-4.5 group-aria-checked:bg-primary-foreground' />
          </span>
        </button>
        <div
          id='approval-description'
          className='mt-2 space-y-3 text-xs leading-relaxed break-keep text-muted-foreground'
        >
          <p>
            화면 조작, 명령 실행, 파일 변경과 추가 권한 요청을 승인창 없이 허용해요. API 요금이
            발생할 수 있어요.
          </p>
          <p className='border-t border-border pt-2.5'>
            다음 승인 요청부터 적용되고 앱을 종료하면 꺼져요.
          </p>
        </div>
        {error && (
          <p
            role='alert'
            className='mt-2 flex items-center justify-between text-xs text-destructive'
          >
            {error}
            <button className='underline' disabled={pending} onClick={() => void syncSetting()}>
              다시 확인
            </button>
          </p>
        )}
      </section>
    </>
  );
}
