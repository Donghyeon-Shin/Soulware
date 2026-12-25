import { useLayoutEffect, useRef, useState } from 'react';
import { Activity, Bot, MessageSquareText, Trash2, UserRound } from 'lucide-react';
import { Button } from '~/components/ui/button';
import type { TranscriptLine } from '~/lib/transcript';

type DebugPanelProps = {
  transcript: TranscriptLine[];
  onClearTranscript: () => void;
};

export default function DebugPanel({ transcript, onClearTranscript }: DebugPanelProps) {
  const [showChat, setShowChat] = useState(false);
  const [event, setEvent] = useState('화면 미리보기 준비 완료');
  const chat = useRef<HTMLDivElement>(null);
  const followLatest = useRef(true);

  useLayoutEffect(() => {
    if (!transcript.length) followLatest.current = true;
    if (showChat && chat.current && followLatest.current) {
      chat.current.scrollTop = chat.current.scrollHeight;
    }
  }, [showChat, transcript]);

  return (
    <section
      className='grid grid-rows-[49px_1fr] border-t border-border bg-card px-6.5 text-card-foreground'
      aria-label='Debug Panel'
    >
      <nav className='flex items-center gap-6 border-b border-border'>
        <button
          id='events'
          className='history-tab'
          aria-pressed={!showChat}
          onClick={() => setShowChat(false)}
        >
          <Activity /> 이벤트
        </button>
        <button
          id='captions'
          className='history-tab'
          aria-pressed={showChat}
          onClick={() => setShowChat(true)}
        >
          <MessageSquareText /> 대화 기록
        </button>
        <Button
          id='clear'
          variant='ghost'
          size='icon-sm'
          className='ml-auto size-7.5'
          title='현재 기록 지우기'
          aria-label='현재 기록 지우기'
          disabled={showChat ? !transcript.length : !event}
          onClick={showChat ? onClearTranscript : () => setEvent('')}
        >
          <Trash2 className='size-4.5' />
        </Button>
      </nav>
      <div
        id='log'
        className='entries'
        role='log'
        data-empty='표시할 이벤트가 없어요.'
        hidden={showChat}
      >
        {event}
      </div>
      <div
        id='chat'
        ref={chat}
        className='entries space-y-1.5'
        role='log'
        data-empty='아직 대화 기록이 없어요.'
        hidden={!showChat}
        onScroll={({ currentTarget }) => {
          const { scrollHeight, scrollTop, clientHeight } = currentTarget;
          followLatest.current = scrollHeight - scrollTop - clientHeight < 24;
        }}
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
