import { useState } from 'react';
import { Activity, MessageSquareText, Trash2 } from 'lucide-react';
import { Button } from '~/components/ui/button';

export default function DebugPanel() {
  const [showChat, setShowChat] = useState(false);
  const [event, setEvent] = useState('화면 미리보기 준비 완료');

  return (
    <section
      className='grid grid-rows-[49px_1fr] border-t border-border bg-card px-6.5 text-card-foreground'
      aria-label='디버그 패널'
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
          disabled={showChat || !event}
          onClick={() => setEvent('')}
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
        className='entries'
        role='log'
        data-empty='아직 대화 기록이 없어요.'
        hidden={!showChat}
      />
    </section>
  );
}
