import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import Header from '~/components/layout/header';
import DebugPanel, { type LogEntry } from '~/components/layout/debugPanel';
import TaskDetails from '~/components/layout/taskDetails';
import type { LogEvent, TaskPreview } from '~/hooks/useLiveSession';
import { taskLabel } from '~/lib/status/taskLabels';
import { transcriptReducer } from '~/lib/transcript';
import VoicePanel from '~/pages/voicePanel';
import './app.css';

function createEvent(message: string, taskId?: string): LogEntry {
  return { time: new Date().toTimeString().slice(0, 8), message, taskId };
}

function Root() {
  const [events, setEvents] = useState(() => [createEvent('앱 준비 완료')]);
  // 라이브 종료 후에도 확인할 수 있도록 개발용 상세 내용은 이벤트와 분리해 보관한다.
  const previews = useRef(new Map<string, TaskPreview>());
  const [selected, setSelected] = useState<TaskPreview>();
  const addEvent = useCallback<LogEvent>((message, task) => {
    const preview = task?.preview;
    if (task?.update) {
      const { selectedExecutor, status, result, sources, capabilityAnswer } = task.update;
      const answer = capabilityAnswer
        ? { result: capabilityAnswer }
        : (selectedExecutor === 'llm' || selectedExecutor === 'computerUse') &&
            status === 'completed' &&
            result
          ? { result, sources }
          : undefined;
      // 분석 중 지운 내역은 복원하지 않는다.
      const original = previews.current.get(task.id);
      if (original) {
        const updated = { ...original, ...task.update };
        previews.current.set(task.id, updated);
        setSelected((current) => (current?.id === task.id ? updated : current));
      }
      setEvents((previous) =>
        previous.map((event) => (event.taskId === task.id ? { ...event, message, answer } : event)),
      );
      return;
    }
    if (preview) previews.current.set(preview.id, preview);
    const entry = createEvent(message, task?.id);
    setEvents((previous) => [...previous, entry]);
  }, []);

  // 라이브를 종료한 직후 도착한 작업 종료 상태도 기존 이벤트에 반영
  useEffect(
    () =>
      window.liveSession?.onTaskUpdate((update) => {
        addEvent(`작업 위임 #${update.number} · ${taskLabel(update)}`, { id: update.id, update });
      }),
    [addEvent],
  );

  function clearEvents() {
    window.liveSession?.clearSources();
    previews.current.clear();
    setSelected(undefined);
    setEvents([]);
  }

  // 대화 기록 관리
  const [transcript, updateTranscript] = useReducer(transcriptReducer, []);

  return (
    <div className='grid h-screen min-h-150 grid-rows-[54px_1fr_clamp(155px,27vh,300px)] select-none border border-border bg-background'>
      <Header />
      <VoicePanel onEvent={addEvent} onTranscript={updateTranscript} />
      <DebugPanel
        events={events}
        onEvent={addEvent}
        onClearEvents={clearEvents}
        onOpenTask={(id) => setSelected(previews.current.get(id))}
        transcript={transcript}
        onClearTranscript={() => updateTranscript('clear')}
      />
      {import.meta.env.DEV && selected && (
        <TaskDetails task={selected} onClose={() => setSelected(undefined)} />
      )}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<Root />);
