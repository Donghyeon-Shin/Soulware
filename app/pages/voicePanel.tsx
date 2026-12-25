import { useEffect, useRef, useState } from 'react';
import { Mic, Square } from 'lucide-react';
import { Button } from '~/components/ui/button';
import MicrophoneLevel from '~/components/ui/microphoneLevel';
import Orb from '~/components/ui/orb';
import { useLiveSession } from '~/hooks/useLiveSession';
import { useMicrophone } from '~/hooks/useMicrophone';
import type { TranscriptLine } from '~/lib/transcript';

type VoicePanelProps = {
  onEvent: (message: string) => void;
  onTranscript: (part: TranscriptLine) => void;
};

function formatElapsed(ms: number) {
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  return `${String(minutes).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}

export default function VoicePanel({ onEvent, onTranscript }: VoicePanelProps) {
  const [mode, setMode] = useState<'데모' | '라이브'>('데모');
  const [demoRunning, setDemoRunning] = useState(false);
  const toggleButton = useRef<HTMLButtonElement>(null);
  const mic = useMicrophone();
  // GPT-Live 세션
  const session = useLiveSession(mic.stream, mic.stop, onTranscript, onEvent);
  const live = mode === '라이브';
  const running = live ? Boolean(mic.stream) : demoRunning;
  const busy = running || mic.pending;
  const phase = demoRunning ? 'demo' : mic.pending ? 'pending' : session.status;
  const previousPhase = useRef(phase);
  const [elapsed, setElapsed] = useState('00:00');
  const lastDuration = useRef('00:00');

  // 전역 단축키도 버튼의 현재 동작과 비활성화 상태를 그대로 따른다.
  useEffect(() => {
    return window.windowControls?.onToggleVoice(() => toggleButton.current?.click());
  }, []);

  // 연결 대기와 서버의 종료 확인 시간은 대화 시간에 포함하지 않는다.
  useEffect(() => {
    const previous = previousPhase.current;
    previousPhase.current = phase;

    if (phase === 'demo' || phase === 'connected') {
      onEvent(phase === 'demo' ? '데모 시작' : 'GPT-Live 연결됨');
      const start = performance.now();
      const readTime = () => formatElapsed(performance.now() - start);
      const timer = window.setInterval(() => setElapsed(readTime()), 250);
      return () => {
        window.clearInterval(timer);
        lastDuration.current = readTime();
      };
    }

    if (phase === 'pending') onEvent('마이크 연결 중');
    else if (phase === 'connecting') onEvent('마이크 연결 완료 · GPT-Live 연결 중');
    else if (phase === 'closing') {
      setElapsed(lastDuration.current);
      onEvent('라이브 종료 중');
    } else if (phase === 'idle') {
      setElapsed('00:00'); // 타이머 초기화
      if (previous === 'demo') onEvent(`데모 종료 · ${lastDuration.current}`);
      else if (previous === 'closing' || previous === 'connected') {
        const reason = mic.error ? `오류 · ${mic.error}` : '라이브 종료';
        onEvent(`${reason} · ${lastDuration.current}`);
      } else if (mic.error) onEvent(`오류 · ${mic.error}`);
      else if (previous === 'pending') onEvent('마이크 연결 취소');
      else if (previous === 'connecting') onEvent('GPT-Live 연결 취소');
    }
  }, [phase, mic.error, onEvent]);

  let state = running ? '듣고 있어요' : '대화 대기 중';
  let action = running ? '대화 종료' : '데모 시작';
  let detail = '화면 미리보기 · 마이크와 API를 사용하지 않아요.';

  // 마이크 상태 및 GPT-Live 세션 상태 업데이트
  if (live) {
    state = mic.pending ? '마이크 연결 중' : '마이크 대기 중';
    action = mic.pending ? '취소' : '라이브 시작';
    detail =
      mic.error ||
      (mic.pending
        ? '마이크 권한을 확인하고 있어요.'
        : '시작하면 음성이 OpenAI로 전송되며 API 요금이 발생해요.');

    if (session.status === 'connecting') {
      state = 'GPT-Live 연결 중';
      action = '연결 취소';
    } else if (session.status === 'connected') {
      state = 'GPT-Live 연결됨';
      action = '라이브 종료';
    } else if (session.status === 'closing') {
      state = '라이브 종료 중';
      action = '종료 확인 중';
    }
  }

  function toggle() {
    if (!live) return setDemoRunning(!demoRunning);
    if (session.status === 'idle') return mic.toggle();
    session.stop();
  }

  return (
    <main className='grid min-h-0 grid-rows-[34px_1fr_54px] px-6.5 pt-5 pb-6 [@media(max-height:670px)]:pt-3 [@media(max-height:670px)]:pb-4'>
      <div className='flex items-center justify-between'>
        <div
          className='flex rounded-lg border border-border bg-muted/30 p-1'
          role='group'
          aria-label='대화 모드'
        >
          <button
            id='demo'
            className='mode-button'
            disabled={busy}
            aria-pressed={mode === '데모'}
            onClick={() => setMode('데모')}
          >
            데모
          </button>
          <button
            id='live'
            className='mode-button'
            disabled={busy}
            aria-pressed={mode === '라이브'}
            onClick={() => setMode('라이브')}
          >
            라이브
          </button>
        </div>
        <div className='flex items-center gap-2.5 font-mono tracking-[0.6px] text-muted-foreground'>
          <i
            className='size-1.75 rounded-full bg-muted-foreground/60 data-[running=true]:bg-primary'
            data-running={phase === 'demo' || phase === 'connected'}
          />
          <span id='elapsed'>{elapsed}</span>
        </div>
      </div>

      <section
        className='grid min-h-0 grid-rows-[1fr_auto_20px] text-center gap-2'
        aria-label='음성 상태'
      >
        <Orb />
        <div className='flex flex-col items-center gap-2'>
          <h1 id='state' className='text-2xl font-extrabold tracking-[-1.3px]' aria-live='polite'>
            {state}
          </h1>
          {/* 마이크 입력 음량 표시 */}
          <p id='detail' className='text-sm tracking-[-0.35px] break-keep text-muted-foreground'>
            {mic.stream ? <MicrophoneLevel stream={mic.stream} /> : detail}
          </p>
        </div>
      </section>

      <Button
        id='toggle'
        ref={toggleButton}
        variant={busy ? 'destructive' : 'default'}
        aria-pressed={running}
        disabled={session.status === 'closing'}
        onClick={toggle}
        className='h-full w-full max-w-115 justify-self-center gap-2.5 rounded-xl text-base font-bold active:scale-99'
      >
        {busy ? <Square className='size-5 fill-current' /> : <Mic className='size-5' />}
        <span id='action'>{action}</span>
      </Button>
    </main>
  );
}
