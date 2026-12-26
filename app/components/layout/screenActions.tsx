import type { ComputerAction } from 'openai/resources/responses/responses';

const buttons = { left: '왼쪽', right: '오른쪽', wheel: '휠', back: '뒤로', forward: '앞으로' };

function position(point: { x: number; y: number }) {
  return `(${point.x}, ${point.y})`;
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
      return `${keys}스크롤 ${position(action)} · 가로 ${action.scroll_x}, 세로 ${action.scroll_y} px`;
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
export function ActionList({ actions }: { actions: ComputerAction[] }) {
  return (
    <div className='entries mb-2 max-h-[22vh] space-y-1.5 rounded-lg bg-primary/5 px-3 py-2'>
      <h3 className='font-semibold text-primary'>제안한 동작 · 캡처 기준 (x, y) px</h3>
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
        return (
          <div key={i}>
            {action.type === 'drag' && (
              <svg
                viewBox={`0 0 ${width} ${height}`}
                className='absolute inset-0 size-full text-primary'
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
            <div
              className='absolute size-4 -translate-1/2 rounded-full border-2 border-primary ring-1 ring-black/70'
              style={{ left: `${(point.x / width) * 100}%`, top: `${(point.y / height) * 100}%` }}
            >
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
