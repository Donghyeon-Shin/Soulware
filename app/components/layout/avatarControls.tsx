import { useEffect, useRef, useState } from 'react';
import { Minus, Move, PanelRightClose, PanelRightOpen, Plus } from 'lucide-react';
import { Button } from '~/components/ui/button';
import { cn } from '~/lib/utils';

type AvatarControlsProps = {
  percent: number;
  onResize: (action: 'larger' | 'smaller' | 'reset') => void;
};

export default function AvatarControls({ percent, onResize }: AvatarControlsProps) {
  const toolbar = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [panelVisible, setPanelVisible] = useState<boolean>();
  const panelAction = panelVisible ? '음성 패널 숨기기' : '음성 패널 열기';

  // VRM 단독 실행에서는 패널 상태를 받지 않으므로 버튼을 표시하지 않는다.
  useEffect(() => window.vrmWindow.onPanelVisibility(setPanelVisible), []);

  useEffect(() => {
    // 클릭 통과 중에도 시선 추적용 커서 좌표로 도구 모음 위에 있는지 확인
    const bar = toolbar.current!;
    let active = false;
    const unsubscribe = window.vrmCursor.onMove(({ x, y }) => {
      const inside = x >= 0 && x < 1 && y >= 0 && y < 1;
      setVisible(inside);
      if (!inside && !active) return;
      const area = bar.parentElement!.getBoundingClientRect();
      const rect = bar.getBoundingClientRect();
      const px = area.left + x * area.width;
      const py = area.top + y * area.height;
      const over =
        inside && px >= rect.left && px < rect.right && py >= rect.top && py < rect.bottom;
      if (over !== active) {
        active = over;
        window.vrmWindow.setControlsActive(active);
      }
    });
    return () => {
      unsubscribe();
      if (active) window.vrmWindow.setControlsActive(false);
    };
  }, []);

  return (
    <div
      ref={toolbar}
      role='group'
      aria-label='아바타 조작'
      inert={!visible}
      className={cn(
        'absolute bottom-3 left-3 flex items-center rounded-2xl border border-white/15 bg-neutral-950/90 p-1 shadow-lg transition-opacity select-none [&_button]:text-neutral-200',
        !visible && 'opacity-0',
      )}
    >
      <div
        title='드래그해서 이동'
        className='grid size-8 place-items-center rounded-xl bg-primary/15 text-primary [-webkit-app-region:drag]'
      >
        <Move className='size-4.5' />
      </div>
      <div className='mx-1.5 h-4 w-px bg-white/15' />
      <Button
        variant='ghost'
        size='icon-sm'
        aria-label='아바타 축소'
        title='축소'
        disabled={percent <= 50}
        onClick={() => onResize('smaller')}
      >
        <Minus />
      </Button>
      <Button
        variant='ghost'
        size='sm'
        className='w-13 px-0 text-xs tabular-nums'
        title='기본 크기로 되돌리기'
        onClick={() => onResize('reset')}
      >
        {percent}%
      </Button>
      <Button
        variant='ghost'
        size='icon-sm'
        aria-label='아바타 확대'
        title='확대'
        disabled={percent >= 200}
        onClick={() => onResize('larger')}
      >
        <Plus />
      </Button>
      {panelVisible !== undefined && (
        <>
          <div className='mx-1.5 h-4 w-px bg-white/15' />
          <Button
            variant='ghost'
            size='sm'
            className='w-18 gap-1.5 rounded-xl text-xs'
            title={panelAction}
            aria-label={panelAction}
            aria-expanded={panelVisible}
            onClick={() => window.vrmWindow.togglePanel()}
          >
            {panelVisible ? <PanelRightClose /> : <PanelRightOpen className='text-primary' />}
            패널
          </Button>
        </>
      )}
    </div>
  );
}
