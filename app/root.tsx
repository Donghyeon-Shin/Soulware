import { createRoot } from 'react-dom/client';
import Header from '~/components/layout/header';
import DebugPanel from '~/components/layout/debugPanel';
import VoicePanel from '~/pages/voicePanel';
import './app.css';

function Root() {
  return (
    <div className='grid h-screen min-h-[600px] grid-rows-[54px_1fr_clamp(155px,27vh,300px)] select-none border border-line bg-surface bg-ambient'>
      <Header />
      <VoicePanel />
      <DebugPanel />
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<Root />);
