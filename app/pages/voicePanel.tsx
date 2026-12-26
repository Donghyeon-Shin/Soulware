import { useEffect, useRef, useState } from 'react';
import { Mic, Square } from 'lucide-react';
import { Button } from '~/components/ui/button';
import MicrophoneLevel from '~/components/ui/microphoneLevel';
import Orb from '~/components/ui/orb';
import { useLiveSession, type LogEvent } from '~/hooks/useLiveSession';
import { useMicrophone } from '~/hooks/useMicrophone';
import { taskActivity } from '~/lib/status/taskLabels';
import { voiceEvent, voiceLabels, type VoiceMode, type VoicePhase } from '~/lib/status/voice';
import type { TranscriptLine } from '~/lib/transcript';

type VoicePanelProps = {
  onEvent: LogEvent;
  onTranscript: (part: TranscriptLine) => void;
};

function formatElapsed(ms: number) {
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  return `${String(minutes).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}

const noTasks = taskActivity([]);

// 연결할 때마다 새로 구독해 이전 세션의 작업 상태가 남지 않게 한다.
function TaskActivity() {
  const [activity, setActivity] = useState(noTasks);
  useEffect(() => window.liveSession?.onTaskActivity(setActivity), []);

  return (
    <span
      role='status'
      title={activity}
      data-idle={activity === noTasks}
      className='min-w-0 flex-1 truncate text-right text-xs font-semibold tracking-[-0.2px] text-primary data-[idle=true]:text-muted-foreground'
    >
      {activity}
    </span>
  );
}

export default function VoicePanel({ onEvent, onTranscript }: VoicePanelProps) {
  const [mode, setMode] = useState<VoiceMode>('데모');
  const [demoRunning, setDemoRunning] = useState(false);
  const toggleButton = useRef<HTMLButtonElement>(null);
  const mic = useMicrophone();
  // GPT-Live 세션
  const session = useLiveSession(mic.stream, mic.stop, onTranscript, onEvent);
  const live = mode === '라이브';
  const running = live ? Boolean(mic.stream) : demoRunning;
  const busy = running || mic.pending;
  const phase: VoicePhase = demoRunning ? 'demo' : mic.pending ? 'pending' : session.status;
  const { state, action, detail } = voiceLabels(mode, phase, mic.error);
  // 타이머
  const previousPhase = useRef(phase);
  const [elapsed, setElapsed] = useState('00:00');
  const lastDuration = useRef('00:00');

  // 전역 단축키도 버튼의 현재 동작과 비활성화 상태를 그대로 따른다.
  useEffect(() => {
    return window.windowControls?.onToggleVoice(() => toggleButton.current?.click());
  }, []);

  // 연결 대기와 서버의 종료 확인 시간은 대화 시간에 포함하지 않는다.
  useEffect(() => {
    const message = voiceEvent(phase, previousPhase.current, lastDuration.current, mic.error);
    previousPhase.current = phase;
    if (phase === 'closing') setElapsed(lastDuration.current);
    if (phase === 'idle') setElapsed('00:00');
    if (message) onEvent(message);

    if (phase === 'demo' || phase === 'connected') {
      const start = performance.now();
      const readTime = () => formatElapsed(performance.now() - start);
      const timer = window.setInterval(() => setElapsed(readTime()), 250);
      return () => {
        window.clearInterval(timer);
        lastDuration.current = readTime();
      };
    }
  }, [phase, mic.error, onEvent]);

  function toggle() {
    if (!live) return setDemoRunning(!demoRunning);
    if (session.status === 'idle') return mic.toggle();
    session.stop();
  }

  return (
    <main className='grid min-h-0 grid-rows-[34px_1fr_54px] px-6.5 pt-5 pb-6 [@media(max-height:670px)]:pt-3 [@media(max-height:670px)]:pb-4'>
      <div className='flex min-w-0 items-center justify-between gap-3'>
        <div
          className='flex shrink-0 rounded-lg border border-border bg-muted/30 p-1'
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
        {phase === 'connected' && <TaskActivity />}
        <div className='flex shrink-0 items-center gap-2.5 font-mono tracking-[0.6px] text-muted-foreground'>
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
