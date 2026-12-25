import { useCallback, useReducer, useState } from 'react';
import { createRoot } from 'react-dom/client';
import Header from '~/components/layout/header';
import DebugPanel from '~/components/layout/debugPanel';
import { transcriptReducer } from '~/lib/transcript';
import VoicePanel from '~/pages/voicePanel';
import './app.css';

function createEvent(message: string) {
  return { time: new Date().toTimeString().slice(0, 8), message };
}

function Root() {
  const [events, setEvents] = useState(() => [createEvent('앱 준비 완료')]);
  // Event 추가
  const addEvent = useCallback((message: string) => {
    const entry = createEvent(message);
    setEvents((previous) => [...previous, entry]);
  }, []);

  // 대화 기록 관리
  const [transcript, updateTranscript] = useReducer(transcriptReducer, []);

  return (
    <div className='grid h-screen min-h-150 grid-rows-[54px_1fr_clamp(155px,27vh,300px)] select-none border border-border bg-background'>
      <Header />
      <VoicePanel onEvent={addEvent} onTranscript={updateTranscript} />
      <DebugPanel
        events={events}
        onClearEvents={() => setEvents([])}
        transcript={transcript}
        onClearTranscript={() => updateTranscript('clear')}
      />
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<Root />);
