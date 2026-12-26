import { useEffect, useRef, useState } from 'react';
import { playResponse } from '~/lib/livePlayback';
import { createLiveTaskFeedback } from '~/lib/liveTaskFeedback';
import { createExpressionTracker, defaultExpression } from '~/lib/status/expression';
import { taskLabel } from '~/lib/status/taskLabels';
import type { LiveStatus } from '~/lib/status/voice';
import { getTaskContext, type TranscriptLine } from '~/lib/transcript';
import type { TaskContext, TaskReport } from '../../src/task/types';

export type TaskPreview = TaskContext &
  TaskReport & {
    title: string;
    elapsed: string;
  };
export type LogEvent = (
  message: string,
  task?: { id: string; preview?: TaskPreview; update?: TaskReport },
) => void;

// GPT-Live 세션 생성 요청 및 연결 상태 관리
export function useLiveSession(
  stream: MediaStream | null,
  stopMicrophone: (message?: string) => void,
  onTranscript: (part: TranscriptLine) => void,
  onEvent: LogEvent,
) {
  const [status, setStatus] = useState<LiveStatus>('connecting');
  const stopSession = useRef<(() => void) | null>(null);

  // 마이크 권한이 승인되어 스트림이 생겼을 때만 연결
  useEffect(() => {
    if (!stream) {
      setStatus('connecting');
      return;
    }
    if (!window.liveSession?.connect) {
      stopMicrophone('음성 연결 기능을 불러오지 못했어요. 앱을 다시 실행해 주세요.');
      return;
    }

    const peer = new RTCPeerConnection(); // WebRTC 연결 생성
    const [track] = stream.getAudioTracks();
    peer.addTrack(track, stream);
    const events = peer.createDataChannel('oai-events'); // 데이터 통신 채널
    const feedback = createLiveTaskFeedback(events, onEvent);
    // 이벤트 로그와 달리 음성 안내는 이 세션에서 등록한 작업만 받는다.
    const unsubscribeResults = window.liveSession.onTaskUpdate(feedback.onTaskUpdate);
    const expressions = createExpressionTracker();
    const taskParts: TranscriptLine[] = [];
    const delegations = new Map<string, { afterMs: number; offsetMs: number; failed: boolean }>();
    let lastDelegationMs = -1;
    let playback: ReturnType<typeof playResponse> | undefined;
    let sessionStart = 0;
    let disposed = false;
    let disconnectedMain = false;
    let timeout = window.setTimeout(() => finish('음성 연결 시간이 초과됐어요.'), 25_000);
    let disconnectTimeout: number | undefined;

    // 마이크 트랙과 분리해 AI 응답만 재생하고 분석한다.
    peer.ontrack = ({ track: remoteTrack }) => {
      if (remoteTrack.kind !== 'audio') return;
      playback?.stop();
      const fail = () =>
        finish('GPT-Live 응답을 재생할 수 없어요. 오디오 출력 설정을 확인해 주세요.');
      try {
        playback = playResponse(remoteTrack, fail);
      } catch {
        fail();
      }
    };

    function stopPlayback() {
      if (!peer.ontrack) return;
      peer.ontrack = null;
      // 재생 종료 시 입과 표정이 함께 초기화된다. 트랙이 오기 전에는 표정만 초기화한다.
      if (playback) playback.stop();
      else window.liveSession.setExpression(defaultExpression);
      playback = undefined;
    }

    function disconnectMain() {
      if (disconnectedMain) return;
      disconnectedMain = true;
      unsubscribeResults();
      feedback.stop();
      try {
        window.liveSession.disconnect();
      } catch {
        console.warn('라이브 종료 요청을 전달하지 못했어요.');
      }
    }

    function dispose() {
      if (disposed) return;
      disposed = true;
      window.clearTimeout(timeout);
      window.clearTimeout(disconnectTimeout);
      stopPlayback();
      events.close();
      peer.close();
      stopSession.current = null;

      disconnectMain();
    }

    function finish(message?: string) {
      if (disposed) return;
      dispose();
      stopMicrophone(message);
    }

    stopSession.current = () => {
      if (!sessionStart || events.readyState !== 'open') return finish();

      // 서버의 종료 확인을 기다리는 동안에도 송신과 재생은 즉시 멈춤 (비동기 처리)
      track.enabled = false; // 마이크 끄기
      disconnectMain(); // 서버의 종료 응답을 기다리지 않고 GPT 분석도 중단
      stopPlayback();
      setStatus('closing');
      try {
        events.send(JSON.stringify({ type: 'session.close' }));
      } catch {
        return disconnected();
      }
      timeout = window.setTimeout(() => finish('서버의 종료 확인을 받지 못했어요.'), 15_000);
    };

    async function registerTask(id: string, offsetMs: number) {
      // 같은 위임은 한 번만 등록하고, 실패한 위임은 원래 시각으로 재시도한다.
      const existing = delegations.get(id);
      if (existing && !existing.failed) return;
      const range = existing ?? { afterMs: lastDelegationMs, offsetMs, failed: false };
      range.failed = false;
      delegations.set(id, range);
      lastDelegationMs = Math.max(lastDelegationMs, range.offsetMs);

      // 위임 이벤트보다 늦게 도착하는 마지막 자막 조각을 잠시 기다린다.
      await new Promise((resolve) => window.setTimeout(resolve, 400));
      if (disposed || !track.enabled) return;
      const context = getTaskContext(
        taskParts,
        range.afterMs,
        range.offsetMs,
        feedback.latestResult(),
      );
      const lastQuestion = feedback.latestQuestion();
      let lastQuestionId: string | undefined;
      if (lastQuestion) {
        const userParts = taskParts.filter(
          (part) =>
            part.speaker === '나' && part.startMs > range.afterMs && part.startMs <= range.offsetMs,
        );
        // 사용자 발화 없이 질문 자체를 다시 위임해도 반복해서 묻지 않는다.
        if (!userParts.length) return;
        if (userParts.some((part) => part.startMs > lastQuestion.startMs && part.text.trim())) {
          lastQuestionId = lastQuestion.id;
        }
      }
      const task = await window.liveSession.registerTask(id, context).catch(() => undefined);
      if (disposed || !track.enabled) return;
      if (!task) {
        range.failed = true;
        onEvent('작업 위임 등록 실패');
        return;
      }
      const title = `작업 위임 #${task.number}`;
      const elapsed = `연결 후 ${(range.offsetMs / 1000).toFixed(1)}초`;
      const history = `이전 대화 ${context.recentConversation.length}개`;
      const preview: TaskPreview | undefined =
        import.meta.env.DEV && task.debugContext
          ? {
              ...task.debugContext,
              id: task.id,
              number: task.number,
              status: 'analyzing',
              title,
              elapsed,
            }
          : undefined;
      onEvent(`${title} 등록 · 분석 중 · ${history}`, { id: task.id, preview });

      // 각 위임은 독립적으로 분석한다. 먼저 등록된 작업의 응답을 기다리지 않는다.
      feedback.trackTask(task.id, id);
      const reports = await window.liveSession
        .analyzeTask(task.id, lastQuestionId)
        .catch(() => undefined);
      const updates: TaskReport[] = reports ?? [
        { id: task.id, number: task.number, status: 'failed', error: '분석 결과를 받지 못했어요.' },
      ];
      for (const update of updates) {
        const label = `작업 위임 #${update.number} · ${taskLabel(update)}`;
        onEvent(update.id === task.id ? `${label} · ${history}` : label, { id: update.id, update });
      }
      if (!disposed && track.enabled && events.readyState === 'open') {
        feedback.send(id, updates);
      }
    }

    events.onmessage = ({ data }) => {
      if (disposed) return;
      let event;
      try {
        event = JSON.parse(data);
      } catch {
        return finish('GPT-Live 응답을 읽을 수 없어요.');
      }
      if (event?.type === 'session.started' && !sessionStart) {
        window.clearTimeout(timeout);
        sessionStart = Date.now();
        setStatus('connected');
      } else if (
        event?.type === 'session.input_transcript.delta' ||
        event?.type === 'session.output_transcript.delta'
      ) {
        if (!sessionStart || typeof event.delta !== 'string' || !event.delta) return;
        feedback.waitForPause();
        const startMs = Number.isFinite(event.start_ms)
          ? event.start_ms
          : Date.now() - sessionStart;
        const part: TranscriptLine = {
          speaker: event.type === 'session.input_transcript.delta' ? '나' : 'AI',
          text: event.delta,
          sessionStart,
          startMs,
          endMs: Number.isFinite(event.end_ms) ? event.end_ms : startMs,
        };
        taskParts.push(part);
        if (taskParts.length > 512) taskParts.shift();
        const reaction = expressions.remember(event.event_id, event.type, part.text);
        if (track.enabled && reaction) window.liveSession.setExpression(reaction);
        if (part.speaker === 'AI') playback?.addTranscript(part);
        onTranscript(part);
      } else if (event?.type === 'session.delegation.created') {
        if (!sessionStart || !track.enabled) return;
        const { id, target } = event.delegation ?? {};
        if (target !== 'client' || typeof id !== 'string' || !id.trim()) return;
        const offsetMs = Number.isFinite(event.offset_ms)
          ? event.offset_ms
          : Date.now() - sessionStart;
        void registerTask(id, offsetMs);
      } else if (
        event?.type === 'session.commentary.appended' ||
        event?.type === 'session.thinking.appended'
      ) {
        if (track.enabled) feedback.handle(event);
      } else if (event?.type === 'decision.event') {
        if (!sessionStart || !track.enabled) return;
        const expression = expressions.read(event); // 표정 분석
        if (expression) window.liveSession.setExpression(expression); // 표정 설정 (Model Input)
      } else if (event?.type === 'session.closed') {
        if (!sessionStart) return finish('연결이 완료되기 전에 서버가 세션을 종료했어요.');
        if (event.reason === 'close_requested') return finish();
        if (event.reason === 'connection_lost') return disconnected();
        finish('서버가 GPT-Live 세션을 종료했어요.');
      } else if (event?.type === 'error') {
        if (feedback.handle(event)) return;
        finish('GPT-Live 세션 오류가 발생했어요.');
      }
    };

    function disconnected() {
      finish('음성 연결이 끊겼어요.');
    }

    events.onclose = disconnected;
    events.onerror = disconnected;
    peer.onconnectionstatechange = () => {
      window.clearTimeout(disconnectTimeout);
      if (peer.connectionState === 'disconnected') {
        disconnectTimeout = window.setTimeout(disconnected, 5_000);
      }
      if (peer.connectionState === 'failed') disconnected();
    };

    // 연결 후보가 모두 모이면 Main에서 SDP 제안에 대한 응답을 받아 적용
    peer.onicegatheringstatechange = async () => {
      if (disposed || peer.iceGatheringState !== 'complete') return;
      peer.onicegatheringstatechange = null;
      const sdp = peer.localDescription?.sdp;
      if (!sdp) return disconnected();

      let answer;
      try {
        answer = await window.liveSession.connect(sdp);
      } catch {
        answer = { error: '세션 생성 요청을 전달하지 못했어요.' };
      }
      if (disposed) return;
      if ('error' in answer) return finish(answer.error);
      await peer.setRemoteDescription({ type: 'answer', sdp: answer.sdp }).catch(disconnected);
    };
    void peer.setLocalDescription().catch(disconnected);
    return dispose;
  }, [stream, stopMicrophone, onTranscript, onEvent]);

  function stop() {
    // 연결 중에는 종료 콜백 등록을 기다리지 않고 스트림을 비워 위의 정리 함수를 실행한다.
    if (status === 'connecting') return stopMicrophone();
    stopSession.current?.();
  }

  return { status: stream ? status : 'idle', stop } as const;
}
