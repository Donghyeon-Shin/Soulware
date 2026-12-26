import type {
  CommentaryAppendEvent,
  CommentaryAppendedEvent,
  ErrorEvent,
  ThinkingAppendEvent,
  ThinkingAppendedEvent,
} from 'openai/resources/live/live';
import type { LiveResult, TaskReport } from '../../src/task/types';

type Feedback = LiveResult & {
  delegationId: string;
  label: string;
  questionId?: string;
  resultId?: string;
};

function executionFeedback(task: TaskReport) {
  if (task.status === 'completed') return task.liveResult;
  if (task.status === 'cancelled') return { content: '작업 취소 완료' };
  if (task.status === 'failed') {
    return { content: `작업 실패\n${task.error ?? '작업을 마치지 못했어요.'}` };
  }
  if (task.status === 'clarifying' && task.question) return { content: task.question };
}

// 확인 질문과 취소·상태·결과 안내는 같은 음성 채널로 전달
export function createLiveTaskFeedback(channel: RTCDataChannel, log: (message: string) => void) {
  const pending = new Map<string, Omit<Feedback, 'content' | 'details'> & { closed: boolean }>();
  let lastQuestion: { id: string; startMs: number } | undefined;
  let lastResult: { id: string; startMs: number } | undefined;
  const delegations = new Map<string, string>();
  const results: Feedback[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;

  // 실행이 분석 응답보다 먼저 끝날 수 있으므로 분석을 요청하기 전에 연결
  function trackTask(taskId: string, delegationId: string) {
    delegations.set(taskId, delegationId);
  }

  function onTaskUpdate(task: TaskReport) {
    const delegationId = delegations.get(task.id);
    if (
      !delegationId ||
      task.status === 'queued' ||
      task.status === 'running' ||
      task.status === 'awaitingApproval'
    )
      return;
    delegations.delete(task.id);
    if (!task.selectedExecutor || task.changedBy) return;
    // 실행 결과와 확인 질문은 원래 위임 ID로 연결
    const feedback = executionFeedback(task);
    if (!feedback) return;
    const question = task.status === 'clarifying';
    results.push({
      ...feedback,
      delegationId,
      label: `작업 위임 #${task.number} · ${question ? '확인 질문' : '결과 안내'} 전달`,
      questionId: question ? task.id : undefined,
      resultId: task.status === 'completed' || task.status === 'failed' ? task.id : undefined,
    });
    waitForPause();
  }

  // 두 화자의 자막이 이어지는 동안에는 작업 결과와 질문을 잠시 미룸
  function waitForPause() {
    if (!results.length) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      const result = results.shift();
      if (!result) return;
      append(result);
      waitForPause();
    }, 650);
  }

  function stop() {
    clearTimeout(timer);
    lastResult = undefined;
    results.length = 0;
    delegations.clear();
    for (const feedback of pending.values()) feedback.closed = true;
  }

  function send(delegationId: string, [task, ...changed]: TaskReport[]) {
    if (!task) return;
    for (const previous of changed) {
      delegations.delete(previous.id);
      closeQuestion(previous.id);
    }
    onTaskUpdate(task); // 실행 준비 중 발생한 오류도 같은 경로로 안내한다.
    if (task.selectedExecutor) return;

    // 정정이나 보충으로 대체된 작업도 cancelled 상태이므로 변경 사유까지 확인
    const cancelled =
      task.status === 'completed' &&
      changed.some(
        (previous) =>
          previous.status === 'cancelled' &&
          previous.changedBy?.number === task.number &&
          previous.changedBy.intent === 'cancel',
      );
    function notify(kind: string, content: string, questionId?: string) {
      const label = `작업 위임 #${task.number} · ${kind} 전달`;
      append({ delegationId, content, label, questionId });
    }

    if (task.status === 'failed' && task.error) {
      notify('분석 실패 안내', `요청 분석 실패 · 실행 전\n${task.error}`);
    } else if (task.status === 'clarifying' && task.question) {
      notify('확인 질문', task.question, task.id);
    } else if (cancelled) {
      notify('취소 안내', '작업 취소 완료');
    } else if (task.capabilityAnswer) {
      notify('가능 여부 답변', `가능 여부 답변 · 실행 안 함\n${task.capabilityAnswer}`);
    } else if (task.statusAnswer) {
      notify('상태 안내', task.statusAnswer);
    }
  }

  function append({ details, ...feedback }: Feedback) {
    // 같은 위임의 참고 자료를 먼저 넣고, 실제로 말할 내용은 한 번만 보냄
    for (const content of details ?? []) {
      sendEvent(
        {
          delegationId: feedback.delegationId,
          label: `${feedback.label} (세부 내용)`,
          content,
        },
        'session.thinking.append',
      );
    }
    sendEvent(feedback, 'session.commentary.append');
  }

  function sendEvent(
    { delegationId, content, label, questionId, resultId, fallback }: Feedback,
    type: CommentaryAppendEvent['type'] | ThinkingAppendEvent['type'],
  ) {
    const eventId = crypto.randomUUID();
    const event: CommentaryAppendEvent | ThinkingAppendEvent = {
      type,
      event_id: eventId,
      delegation_id: delegationId,
      content: questionId ? `확인 질문\n${content}` : content, // Codex 확인 질문은 별도로 표시
    };
    try {
      channel.send(JSON.stringify(event));
      pending.set(eventId, { delegationId, questionId, resultId, label, fallback, closed: false });
    } catch {
      log(`${label} 실패`);
    }
  }

  function handle(event: CommentaryAppendedEvent | ThinkingAppendedEvent | ErrorEvent) {
    const eventId =
      event.client_event_id ?? (event.type === 'error' && event.error?.client_event_id);
    if (!eventId) return false;
    const feedback = pending.get(eventId);
    if (!feedback) return false;
    pending.delete(eventId);
    if (feedback.closed || event.type === 'session.thinking.appended') return true;

    if (event.type === 'error') {
      // 서버에서 원문 길이를 거절한 경우에만 같은 위임에 요약 요청
      const { code, message } = event.error;
      if (
        feedback.fallback &&
        (/too_many_tokens|token_limit_exceeded|content_too_long/i.test(code) ||
          /\b500 tokens?\b|\btokens?\b.*\b500\b/i.test(message))
      ) {
        append({
          delegationId: feedback.delegationId,
          resultId: feedback.resultId,
          label: feedback.label,
          content: feedback.fallback,
        });
        return true;
      }
      log(`${feedback.label} 실패`);
    } else {
      // 확인 질문만 새 답변을 기다림
      if (feedback.questionId && (!lastQuestion || event.start_ms >= lastQuestion.startMs)) {
        lastQuestion = { id: feedback.questionId, startMs: event.start_ms };
      }
      // 응답이 도착한 순서와 관계없이 Live에서 가장 최근에 받은 실행 결과만 이어 쓴다.
      if (
        feedback.resultId &&
        Number.isFinite(event.start_ms) &&
        (!lastResult || event.start_ms >= lastResult.startMs)
      ) {
        lastResult = { id: feedback.resultId, startMs: event.start_ms };
      }
      log(feedback.label);
    }
    return true;
  }

  function closeQuestion(taskId: string) {
    const queued = results.findIndex((item) => item.questionId === taskId);
    if (queued >= 0) results.splice(queued, 1);
    if (lastQuestion?.id === taskId) lastQuestion = undefined;
    for (const feedback of pending.values()) {
      if (feedback.questionId === taskId) feedback.closed = true;
    }
  }

  return {
    trackTask,
    onTaskUpdate,
    waitForPause,
    stop,
    send,
    handle,
    latestQuestion: () => lastQuestion,
    latestResult: () => lastResult,
  };
}
