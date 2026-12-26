import { useLayoutEffect, useRef, useState } from 'react';
import { ZoomIn, ZoomOut } from 'lucide-react';
import { ActionList, ActionMarkers, WindowSelect } from '~/components/layout/screenActions';
import { Button } from '~/components/ui/button';
import type { ScreenApproval } from '~/lib/status/computerUse';
import ApprovalDialog from './approvalDialog';

export default function ComputerUseApproval({ request }: { request: ScreenApproval }) {
  const { input, taskNumber, reason } = request;
  const [windowIndex, setWindowIndex] = useState(
    'windows' in input ? input.defaultWindowIndex : undefined,
  );
  const windows = 'windows' in input ? input.windows : undefined;
  const combined = !input.batch && !windows && !!input.keyboard;
  const kind = input.batch ? 'batch' : windows || combined ? 'keyboard' : 'pointer';
  const { decide } = window.approval;

  function approve() {
    if (windows) {
      if (windowIndex !== undefined) decide({ kind, windowIndex });
      return;
    }
    decide({ kind });
  }

  return (
    <ApprovalDialog
      source='Computer Use'
      taskNumber={taskNumber}
      title={input.batch ? '이 동작들을 순서대로 실행할까요?' : '이 화면을 조작할까요?'}
      reason={reason}
      onApprove={approve}
      approveLabel={
        input.batch
          ? `동작 ${request.actions.length}개 허용`
          : combined
            ? '클릭과 키 입력 허용'
            : '허용'
      }
      disabled={!!windows && windowIndex === undefined}
      footer={
        windows && (
          <WindowSelect windows={windows} windowIndex={windowIndex} onSelect={setWindowIndex} />
        )
      }
      alternative={
        combined && (
          <Button variant='outline' onClick={() => decide({ kind: 'pointer' })}>
            클릭만
          </Button>
        )
      }
    >
      <ScreenPreview {...request} windowIndex={windowIndex} />
    </ApprovalDialog>
  );
}

function ScreenPreview({
  frame,
  actions,
  input,
  windowIndex,
}: ScreenApproval & { windowIndex?: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(false);
  const { width, height, rgba } = frame;
  const title =
    'title' in input
      ? input.title
      : windowIndex === undefined
        ? undefined
        : input.windows[windowIndex];

  useLayoutEffect(() => {
    // 제안에 사용한 화면을 그대로 표시. 승인창을 열 때 새로 캡처하지 않음.
    const context = canvas.current?.getContext('2d');
    context?.putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0);
  }, [rgba, width, height]);

  useLayoutEffect(() => {
    const view = viewport.current;
    const first = actions[0];
    const target = first.type === 'drag' ? first.path[0] : 'x' in first ? first : null;
    if (!zoom || !view || !target) return;
    view.scrollTo(target.x - view.clientWidth / 2, target.y - view.clientHeight / 2);
  }, [zoom, actions]);

  return (
    <div className='space-y-2'>
      <div
        ref={viewport}
        className='max-h-[40vh] overflow-auto rounded-lg border border-border bg-background'
      >
        <div
          className='relative mx-auto'
          style={{ width: zoom ? width : `min(100%, ${width}px, ${(38 * width) / height}vh)` }}
        >
          <canvas
            ref={canvas}
            aria-label='조작할 화면'
            width={width}
            height={height}
            className='block h-auto w-full'
          />
          <ActionMarkers actions={actions} width={width} height={height} />
        </div>
      </div>
      <div className='flex items-center justify-between gap-2'>
        <span className='min-w-0 truncate' title={title}>
          {title ? `대상 창 · ${title}` : '아래에서 입력할 창을 선택해 주세요.'}
        </span>
        <Button size='sm' variant='outline' onClick={() => setZoom(!zoom)}>
          {zoom ? <ZoomOut /> : <ZoomIn />} {zoom ? '창에 맞춤' : '원본 크기'}
        </Button>
      </div>
      <ActionList actions={actions} />
      <p className='text-xs leading-relaxed text-muted-foreground'>
        실행 후 새 화면과 입력 기록을 OpenAI에 보내 결과를 확인할 때마다 1회 과금될 수 있어요.
      </p>
    </div>
  );
}
