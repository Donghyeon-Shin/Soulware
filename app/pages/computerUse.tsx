import { createRoot } from 'react-dom/client';
import { AudioLines } from 'lucide-react';
import type { InputEffect } from '../../src/computerUse/effect';
import '../app.css';
import './computerUse.css';

const labels = {
  click: '클릭',
  double_click: '더블 클릭',
  drag: '드래그',
  scroll: '스크롤',
  keyboard: '키보드 입력',
  clickInput: '클릭 후 입력',
  preview: '효과 테스트',
};

// Computer Use 효과 표시
function ComputerUse({ action, phase, point, escape }: InputEffect) {
  const nearTop = point && point.y < 96 && Math.abs(point.x - innerWidth / 2) < 175;
  return (
    <div className='control-layer fixed inset-0' data-phase={phase} aria-hidden>
      <div className='control-frame absolute inset-0 rounded-2xl' />
      <div
        className={`absolute left-1/2 flex h-9 -translate-x-1/2 items-center gap-2 rounded-full border border-white/20 bg-[#101a22]/95 px-3.5 text-[13px] font-semibold whitespace-nowrap text-white shadow-[0_3px_16px_#0004] ${nearTop ? 'bottom-4' : 'top-4'}`}
      >
        <AudioLines className='size-4.5 text-[#83f5d4]' />
        <span>Soulware</span>
        <span className='text-[#a3f9e6]'>{labels[action]}</span>
        {escape && (
          <span
            className={`ml-1 flex items-center gap-1.5 border-l border-white/20 pl-3 text-xs font-medium text-white/80 ${phase === 'done' ? 'invisible' : ''}`}
          >
            <kbd className='rounded border border-white/25 px-1 font-sans text-[11px]'>Esc</kbd>
            중지
          </span>
        )}
      </div>
      {point && (
        <div className='absolute' style={{ left: point.x, top: point.y }}>
          {/* 가리키기 미리보기와 같은 링. 드래그 중에도 파동을 이어 간다. */}
          <div className='control-ring absolute -left-5 -top-5 size-10 rounded-full border-2 border-[#a5f6ec] shadow-[0_0_0_1px_#16444399,0_0_11px_#63e4d585,inset_0_0_8px_#63e4d560]'>
            {phase !== 'done' && (
              <span className='absolute -inset-0.5 rounded-full border border-[#b8fff6] motion-safe:animate-[ping_1.6s_ease-out_infinite]' />
            )}
            <svg
              className='absolute -top-0.5 right-0 size-3 fill-white stroke-none drop-shadow-[0_0_3px_#8efff1]'
              viewBox='0 0 16 16'
            >
              <path d='M8 0C9 6 10 7 16 8C10 9 9 10 8 16C7 10 6 9 0 8C6 7 7 6 8 0Z' />
            </svg>
          </div>
          {(phase === 'ready' || (action === 'preview' && phase === 'dragging')) && (
            <svg
              viewBox='0 0 34 38'
              className='control-pointer absolute -left-0.75 -top-0.75 h-9.5 w-8.5 stroke-white stroke-[1.5] drop-shadow-[0_2px_3px_#021327b0]'
            >
              <defs>
                <linearGradient id='pointer' x1='0' y1='0' x2='.65' y2='1'>
                  <stop stopColor='#86ffdc' />
                  <stop offset='.54' stopColor='#46cfed' />
                  <stop offset='1' stopColor='#9487ff' />
                </linearGradient>
              </defs>
              <path
                fill='url(#pointer)'
                d='M3 5Q2 1.5 5.5 3L29 16Q32 18 28 19L19 21L13 30Q11 33 10 29Z'
              />
            </svg>
          )}
        </div>
      )}
    </div>
  );
}

const root = createRoot(document.getElementById('root')!);
let sequence = 0;
const unsubscribe = window.computerUseEffect.onChange((effect) => {
  if (effect.phase === 'ready') sequence++;
  root.render(<ComputerUse key={sequence} {...effect} />);
});
if (import.meta.hot) import.meta.hot.dispose(unsubscribe);
