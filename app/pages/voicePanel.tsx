import { useState } from 'react';
import { Mic, Square } from 'lucide-react';
import { Button } from '~/components/ui/button';
import Orb from '~/components/ui/orb';

export default function VoicePanel() {
  const [mode, setMode] = useState<'데모' | '라이브'>('데모');
  const [running, setRunning] = useState(false);

  return (
    <main className='grid min-h-0 grid-rows-[34px_1fr_54px] px-6.5 pt-[19px] pb-[25px] [@media(max-height:670px)]:pt-3 [@media(max-height:670px)]:pb-4'>
      <div className='flex items-center justify-between'>
        <div
          className='flex rounded-[10px] border border-line bg-[#090b10a6] p-[3px]'
          role='group'
          aria-label='대화 모드'
        >
          <button
            id='demo'
            className='mode-button'
            disabled={running}
            aria-pressed={mode === '데모'}
            onClick={() => setMode('데모')}
          >
            데모
          </button>
          <button
            id='live'
            className='mode-button'
            disabled={running}
            aria-pressed={mode === '라이브'}
            onClick={() => setMode('라이브')}
          >
            라이브
          </button>
        </div>
        <div className='flex items-center gap-2.5 font-mono tracking-[0.6px] text-[#bac0cc]'>
          <i
            className='size-[7px] rounded-full bg-[#737e93] data-[running=true]:bg-mint data-[running=true]:shadow-[0_0_10px_#56ffce99]'
            data-running={running}
          />
          <span id='elapsed'>00:00</span>
        </div>
      </div>

      <section
        className='grid min-h-0 grid-rows-[1fr_auto_50px] text-center'
        aria-label='음성 상태'
      >
        <Orb />
        <h1 id='state' className='text-[24px] font-[650] tracking-[-1.3px]' aria-live='polite'>
          {running ? '듣고 있어요' : '대화 대기 중'}
        </h1>
        <p id='detail' className='mt-[7px] text-[13px] tracking-[-0.35px] break-keep text-muted'>
          화면 미리보기 · 마이크와 API를 사용하지 않아요.
        </p>
      </section>

      <Button
        id='toggle'
        aria-pressed={running}
        onClick={() => setRunning(!running)}
        className='h-full w-full max-w-[460px] justify-self-center gap-2.5 rounded-[14px] text-[15px] font-bold hover:bg-mint hover:brightness-107 active:scale-99 aria-pressed:bg-[#ffb7b1] aria-pressed:text-[#431416]'
      >
        {running ? <Square className='size-5 fill-current' /> : <Mic className='size-5' />}
        <span id='action'>{running ? '대화 종료' : `${mode} 시작`}</span>
      </Button>
    </main>
  );
}
