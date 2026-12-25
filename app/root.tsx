import { useReducer } from 'react';
import { createRoot } from 'react-dom/client';
import Header from '~/components/layout/header';
import DebugPanel from '~/components/layout/debugPanel';
import { transcriptReducer } from '~/lib/transcript';
import VoicePanel from '~/pages/voicePanel';
import './app.css';

function Root() {
  // 대화 기록 관리
  const [transcript, updateTranscript] = useReducer(transcriptReducer, []);

  return (
    <div className='grid h-screen min-h-150 grid-rows-[54px_1fr_clamp(155px,27vh,300px)] select-none border border-border bg-background'>
      <Header />
      <VoicePanel onTranscript={updateTranscript} />
      <DebugPanel transcript={transcript} onClearTranscript={() => updateTranscript('clear')} />
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<Root />);
