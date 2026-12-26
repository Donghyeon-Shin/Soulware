import { useState } from 'react';
import type { ComputerAction } from 'openai/resources/responses/responses';
import { Button } from '~/components/ui/button';
import type { InputOffer } from '../../../src/computerUse/click';

const buttons = { left: '왼쪽', right: '오른쪽', wheel: '휠', back: '뒤로', forward: '앞으로' };

function position(point: { x: number; y: number }) {
  return `(${point.x}, ${point.y})`;
}

function pointerLabel(action?: ComputerAction) {
  switch (action?.type) {
    case 'click':
      return action.button === 'left' ? '1번 위치 왼쪽 클릭' : undefined;
    case 'double_click':
      return '1번 위치 더블 클릭';
    case 'drag':
      return '1번 경로 드래그';
    case 'scroll':
      return '1번 위치 스크롤';
  }
}

// 기본 대상이 있어도 사용자가 입력할 창을 바꿀 수 있음.
export function WindowSelect({
  windows,
  windowIndex,
  onSelect,
}: {
  windows: string[];
  windowIndex?: number;
  onSelect: (index: number) => void;
}) {
  return (
    <select
      aria-label='입력할 창'
      className='h-8 min-w-0 flex-1 truncate rounded-md border border-input bg-background px-2 text-[13px]'
      value={windowIndex ?? ''}
      title={windowIndex === undefined ? '입력할 창을 선택해 주세요.' : windows[windowIndex]}
      onChange={(event) => onSelect(Number(event.target.value))}
    >
      <option value='' disabled>
        입력할 창을 선택해 주세요
      </option>
      {windows.map((title, index) => (
        <option key={index} value={index}>
          {title}
        </option>
      ))}
    </select>
  );
}

export function InputButtons({
  offer,
  first,
  onRun,
}: {
  offer: Exclude<InputOffer, { reason: string }>;
  first: ComputerAction;
  onRun: (kind: 'pointer' | 'keyboard', windowIndex?: number) => void;
}) {
  const [windowIndex, setWindowIndex] = useState(
    'windows' in offer ? offer.defaultWindowIndex : undefined,
  );
  if ('windows' in offer) {
    return (
      <div className='mb-2 flex items-center gap-2'>
        <WindowSelect windows={offer.windows} windowIndex={windowIndex} onSelect={setWindowIndex} />
        <Button
          size='sm'
          disabled={windowIndex === undefined}
          onClick={() => onRun('keyboard', windowIndex)}
        >
          {offer.keyboard}
        </Button>
      </div>
    );
  }
  const pointer = pointerLabel(first);
  if (!pointer) return null;
  return (
    <div className={offer.keyboard ? 'mb-2 space-y-2' : 'mb-2 flex items-center gap-2'}>
      <span className='block min-w-0 flex-1 truncate text-[13px]' title={offer.title}>
        대상 창 · {offer.title}
      </span>
      <div className='flex flex-wrap gap-2'>
        <Button size='sm' onClick={() => onRun('pointer')}>
          {pointer}
        </Button>
        {offer.keyboard && (
          <Button size='sm' variant='outline' onClick={() => onRun('keyboard')}>
            클릭 후 {offer.keyboard}
          </Button>
        )}
      </div>
    </div>
  );
}

function scrollDistance({ scroll_x: x, scroll_y: y }: ComputerAction.Scroll) {
  const directions = [];
  if (x) directions.push(`${x > 0 ? '오른쪽' : '왼쪽'}으로 약 ${Math.abs(x)}px`);
  if (y) directions.push(`${y > 0 ? '아래' : '위'}로 약 ${Math.abs(y)}px`);
  return directions.join(', ') || '0px';
}

// Computer Use 조작 동작
function describe(action: ComputerAction) {
  const keys = 'keys' in action && action.keys?.length ? action.keys.join(' + ') + ' + ' : '';
  switch (action.type) {
    case 'click':
      return `${keys}${buttons[action.button]} 클릭 ${position(action)}`;
    case 'double_click':
      return `${keys}더블 클릭 ${position(action)}`;
    case 'move':
      return `${keys}마우스 이동 ${position(action)}`;
    case 'scroll':
      return `${keys}스크롤 ${position(action)} · ${scrollDistance(action)}`;
    case 'drag':
      return `${keys}드래그 ${position(action.path[0])} → ${position(action.path.at(-1)!)}`;
    case 'keypress':
      return `키 누르기 · ${action.keys.join(' + ')}`;
    case 'type':
      return `텍스트 입력 · “${action.text}”`;
    case 'wait':
      return '대기';
    case 'screenshot':
      return '새 화면 캡처 요청 · 자동으로 캡처하지 않아요.';
  }
}

// Computer Use 제안한 동작 목록
export function ActionList({ actions, next }: { actions: ComputerAction[]; next?: boolean }) {
  return (
    <div className='entries mb-2 max-h-[22vh] space-y-1.5 rounded-lg bg-primary/5 px-3 py-2'>
      <h3 className='font-semibold text-primary'>
        {next ? '목표 달성 전 · 다음 동작' : '제안한 동작'} · 캡처 기준 (x, y) px
      </h3>
      <ol className='space-y-1'>
        {actions.map((action, i) => (
          <li key={i} className='flex gap-2 text-foreground'>
            <span className='mt-0.5 grid size-4.5 shrink-0 place-items-center rounded-full bg-primary text-xs font-semibold text-primary-foreground'>
              {i + 1}
            </span>
            <span className='min-w-0 wrap-anywhere whitespace-pre-wrap tabular-nums'>
              {describe(action)}
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

// 이미지 위에 Action Marker 표시
export function ActionMarkers({
  actions,
  width,
  height,
}: {
  actions: ComputerAction[];
  width: number;
  height: number;
}) {
  return (
    <div aria-hidden className='pointer-events-none absolute inset-0 overflow-hidden'>
      {actions.map((action, i) => {
        const point = action.type === 'drag' ? action.path[0] : 'x' in action ? action : null;
        if (!point) return null;
        const end = action.type === 'drag' ? action.path.at(-1) : undefined;
        return (
          <div key={i}>
            {action.type === 'drag' && (
              <svg
                viewBox={`0 0 ${width} ${height}`}
                className='absolute inset-0 size-full text-primary drop-shadow-sm'
              >
                <polyline
                  points={action.path.map(({ x, y }) => `${x},${y}`).join(' ')}
                  stroke='currentColor'
                  strokeWidth='2'
                  vectorEffect='non-scaling-stroke'
                  fill='none'
                />
              </svg>
            )}
            {end && (
              <div
                className='absolute size-3 -translate-1/2 rounded-xs bg-primary ring-1 ring-black/70'
                style={{ left: `${(end.x / width) * 100}%`, top: `${(end.y / height) * 100}%` }}
              />
            )}
            <div
              className='absolute size-4 -translate-1/2 rounded-full border-2 border-primary ring-1 ring-black/70'
              style={{ left: `${(point.x / width) * 100}%`, top: `${(point.y / height) * 100}%` }}
            >
              {action.type === 'scroll' && (action.scroll_x !== 0 || action.scroll_y !== 0) && (
                <span
                  className='grid size-full place-items-center rounded-full bg-primary text-xs leading-none text-primary-foreground'
                  style={{ rotate: `${Math.atan2(action.scroll_y, action.scroll_x)}rad` }}
                >
                  ➜
                </span>
              )}
              <span
                className={`absolute grid size-4.5 place-items-center rounded-full bg-primary text-xs font-bold text-primary-foreground shadow-md ${point.y > height / 2 ? 'bottom-3' : 'top-3'} ${point.x > width / 2 ? 'right-3' : 'left-3'}`}
              >
                {i + 1}
              </span>
            </div>
          </div>
        );
      })}
    </div>
  );
}
