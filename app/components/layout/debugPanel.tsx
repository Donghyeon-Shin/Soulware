import { useLayoutEffect, useRef, useState } from 'react';
import {
  Activity,
  BellRing,
  Bot,
  Camera,
  ChevronDown,
  ChevronRight,
  MessageSquareText,
  MousePointerClick,
  Square,
  Trash2,
  UserRound,
} from 'lucide-react';
import { Button } from '~/components/ui/button';
import CapturePreview from './capturePreview';
import LlmAnswer, { type Answer } from './llmAnswer';
import { codexLoginLabels } from '~/lib/status/codex';
import type { TranscriptLine } from '~/lib/transcript';

export type LogEntry = { time: string; message: string; taskId?: string; answer?: Answer };

type DebugPanelProps = {
  events: LogEntry[];
  onEvent: (message: string) => void;
  onClearEvents: () => void;
  onOpenTask: (id: string) => void;
  transcript: TranscriptLine[];
  onClearTranscript: () => void;
};

// 이전 기록을 읽고 있을 땐 스크롤 위치를 유지한다.
function useLogScroll(visible: boolean, entries: unknown[]) {
  const ref = useRef<HTMLDivElement>(null);
  const followLatest = useRef(true);

  useLayoutEffect(() => {
    if (!entries.length) followLatest.current = true;
    if (visible && ref.current && followLatest.current) {
      ref.current.scrollTop = ref.current.scrollHeight;
    }
  }, [visible, entries]);

  function onScroll() {
    if (!ref.current || !visible) return;
    const { scrollHeight, scrollTop, clientHeight } = ref.current;
    followLatest.current = scrollHeight - scrollTop - clientHeight < 24;
  }

  return { ref, onScroll };
}

export default function DebugPanel({
  events,
  onEvent,
  onClearEvents,
  onOpenTask,
  transcript,
  onClearTranscript,
}: DebugPanelProps) {
  const [showChat, setShowChat] = useState(false);
  const [checkingCodex, setCheckingCodex] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [testingEffect, setTestingEffect] = useState(false);
  const [captureMode, setCaptureMode] = useState<'screen' | 'window'>();
  const log = useLogScroll(!showChat, events);
  const chat = useLogScroll(showChat, transcript);

  async function checkCodex() {
    setCheckingCodex(true);
    try {
      const status = await window.codex.checkLogin();
      onEvent(`Codex · ${codexLoginLabels[status]}`);
    } catch {
      onEvent(`Codex · ${codexLoginLabels.failed}`);
    } finally {
      setCheckingCodex(false);
    }
  }

  async function previewApproval() {
    setPreviewing(true);
    try {
      const decision = await window.codex.previewApproval();
      const labels = { accept: '허용', decline: '거절', cancel: '취소' };
      onEvent(`Codex 승인 미리보기 · ${labels[decision]}`);
    } catch {
      onEvent('Codex 승인창을 열지 못했어요.');
    } finally {
      setPreviewing(false);
    }
  }

  async function previewEffect() {
    const capture = window.windowCapture;
    if (!capture) return;
    if (testingEffect) return capture.previewEffect(false);
    setTestingEffect(true);
    try {
      const result = await capture.previewEffect(true);
      const labels = { done: '완료', stopped: '중지', busy: '이미 실행 중' };
      onEvent(`Computer Use 효과 테스트 · ${labels[result]}`);
    } catch {
      onEvent('Computer Use 효과를 표시하지 못했어요.');
    } finally {
      setTestingEffect(false);
    }
  }

  return (
    <section
      className='grid grid-rows-[49px_1fr] border-t border-border bg-card px-6.5 text-card-foreground'
      aria-label='Debug Panel'
    >
      <nav className='flex items-center gap-2.5 border-b border-border whitespace-nowrap min-[630px]:gap-5'>
        <button
          id='events'
          className='history-tab'
          aria-pressed={!showChat}
          onClick={() => setShowChat(false)}
        >
          <Activity className='hidden min-[550px]:inline' /> 이벤트
        </button>
        <button
          id='captions'
          className='history-tab'
          aria-pressed={showChat}
          onClick={() => setShowChat(true)}
        >
          <MessageSquareText className='hidden min-[550px]:inline' /> 대화 기록
        </button>
        <div className='ml-auto flex items-center gap-1 min-[510px]:gap-1.5'>
          {import.meta.env.DEV && !showChat && (
            <Button
              id='preview-effect'
              variant={testingEffect ? 'secondary' : 'outline'}
              size='sm'
              className='h-7 w-15 gap-1 px-2 text-xs transition-colors has-[>svg]:px-2 min-[490px]:w-25'
              title={
                testingEffect
                  ? '효과 테스트 중지 (Esc)'
                  : '캡처나 실제 입력 없이 커서 효과와 손가락 모션 미리보기'
              }
              aria-label={testingEffect ? '효과 테스트 중지' : '효과 테스트'}
              disabled={!window.windowCapture}
              onClick={previewEffect}
            >
              {testingEffect ? (
                <Square className='size-3 fill-current' />
              ) : (
                <MousePointerClick className='size-3.5' />
              )}
              {testingEffect ? (
                '중지'
              ) : (
                <span>
                  효과<span className='hidden min-[490px]:inline'> 테스트</span>
                </span>
              )}
            </Button>
          )}
          {import.meta.env.DEV && !showChat && (
            <div className='flex'>
              <Button
                id='preview-capture'
                variant='outline'
                size='icon-sm'
                className='size-7 rounded-r-none'
                title='전체 화면 캡처 (마우스가 있는 모니터)'
                aria-label='전체 화면 캡처'
                disabled={testingEffect || !window.windowCapture}
                onClick={() => setCaptureMode('screen')}
              >
                <Camera className='size-3.5' />
              </Button>
              <Button
                id='preview-window'
                variant='outline'
                size='icon-sm'
                className='h-7 w-5 rounded-l-none border-l-0'
                title='개별 창 선택'
                aria-label='개별 창 선택'
                aria-haspopup='dialog'
                disabled={testingEffect || !window.windowCapture}
                onClick={() => setCaptureMode('window')}
              >
                <ChevronDown className='size-3.5' />
              </Button>
            </div>
          )}
          {import.meta.env.DEV && !showChat && (
            <Button
              id='preview-approval'
              variant='outline'
              size='sm'
              className='h-7 gap-1 px-2 text-xs has-[>svg]:px-2'
              title='Codex 승인창과 알림음 미리보기'
              aria-label='Codex 승인 테스트'
              disabled={previewing || !window.codex}
              onClick={previewApproval}
            >
              <BellRing className='size-3.5' />
              <span className='hidden min-[620px]:inline'>승인 테스트</span>
            </Button>
          )}
          {!showChat && (
            <Button
              id='check-codex'
              variant='outline'
              size='sm'
              className='h-7 px-2 text-xs'
              title='Codex App Server 연결 및 ChatGPT 로그인 확인'
              disabled={checkingCodex || !window.codex}
              onClick={checkCodex}
            >
              {checkingCodex ? (
                '확인 중…'
              ) : (
                <span>
                  Codex<span className='hidden min-[470px]:inline'> 확인</span>
                </span>
              )}
            </Button>
          )}
          <Button
            id='clear'
            variant='ghost'
            size='icon-sm'
            className='size-7.5'
            title='현재 기록 지우기'
            aria-label='현재 기록 지우기'
            disabled={showChat ? !transcript.length : !events.length}
            onClick={showChat ? onClearTranscript : onClearEvents}
          >
            <Trash2 className='size-4.5' />
          </Button>
        </div>
      </nav>
      {import.meta.env.DEV && captureMode && (
        <CapturePreview
          mode={captureMode}
          onClose={() => setCaptureMode(undefined)}
          onEvent={onEvent}
        />
      )}
      <div
        id='log'
        {...log}
        className='entries space-y-1.5'
        role='log'
        data-empty='표시할 이벤트가 없어요.'
        hidden={showChat}
      >
        {events.map(({ time, message, taskId, answer }, index) => (
          <div key={index} className='grid grid-cols-[auto_1fr] gap-2'>
            <span className='font-mono text-xs leading-[1.75] text-muted-foreground'>{time}</span>
            {import.meta.env.DEV && taskId ? (
              <button
                className='justify-between rounded-sm text-left text-primary hover:underline underline-offset-3'
                aria-haspopup='dialog'
                title='이벤트 상세 보기'
                onClick={() => onOpenTask(taskId)}
              >
                {/* Event 상세 보기 */}
                <span className='wrap-anywhere whitespace-pre-wrap'>{message}</span>
                <ChevronRight className='size-4 shrink-0' />
              </button>
            ) : (
              <span className='wrap-anywhere whitespace-pre-wrap'>{message}</span>
            )}
            {answer && (
              <div className='col-start-2 min-w-0'>
                <LlmAnswer {...answer} compact />
              </div>
            )}
          </div>
        ))}
      </div>
      <div
        id='chat'
        {...chat}
        className='entries space-y-1.5'
        role='log'
        data-empty='아직 대화 기록이 없어요.'
        hidden={!showChat}
      >
        {/* 대화 기록 표시 */}
        {transcript.map((line, index) => (
          <div key={index} className='grid grid-cols-[auto_2.5rem_1fr] gap-2'>
            <span className='font-mono text-xs leading-[1.75] text-muted-foreground'>
              {new Date(line.sessionStart + line.startMs).toTimeString().slice(0, 8)}
            </span>
            <span
              className='flex h-lh items-center gap-1 font-medium text-foreground data-[speaker=AI]:text-primary'
              data-speaker={line.speaker}
            >
              {line.speaker === 'AI' ? (
                <Bot aria-hidden='true' />
              ) : (
                <UserRound aria-hidden='true' />
              )}
              {line.speaker}:
            </span>
            <span className='wrap-anywhere whitespace-pre-wrap'>{line.text}</span>
          </div>
        ))}
      </div>
    </section>
  );
}
