import type {
  CommentaryAppendEvent,
  CommentaryAppendedEvent,
  ErrorEvent,
} from 'openai/resources/live/live';
import type { TaskReport } from '../../src/task/types';

// Codex의 턴이 끝났다고 작업이 성공한 것은 아니다. 실제 답변의 요약만 전달한다.
function codexSummary(task: TaskReport) {
  if (task.status === 'cancelled') return '작업 취소 완료';
  if (task.status === 'failed') return `작업 실패\n${task.error ?? '작업을 마치지 못했어요.'}`;
  if (task.status !== 'completed') return;

  const firstLine = task.result
    ?.trim()
    .split(/[\r\n]/, 1)[0]
    .trim();
  // Live의 500토큰 한도를 넘기거나 문장을 중간에 잘라 뜻이 바뀌지 않게 한다.
  if (!firstLine || Array.from(firstLine).length > 110 || /^(?:```|~~~)/.test(firstLine)) {
    return '작업 결과는 이벤트 로그에서 확인할 수 있어요.';
  }
  return `작업 결과\n${firstLine}`;
}

// 확인 질문과 취소·상태·결과 안내는 같은 음성 채널로 전달
export function createLiveTaskFeedback(channel: RTCDataChannel, log: (message: string) => void) {
  const pending = new Map<string, { questionId?: string; label: string; closed: boolean }>();
  let lastQuestion: { id: string; startMs: number } | undefined;
  const delegations = new Map<string, string>();
  const results: { delegationId: string; number: number; content: string; questionId?: string }[] =
    [];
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
    if (task.selectedExecutor !== 'codex' || task.changedBy) return;
    // Codex의 확인 질문도 같은 위임 ID로 보내야 짧은 대답을 원래 작업에 연결할 수 있다.
    const question = task.status === 'clarifying' ? task.question : undefined;
    const content = question ?? codexSummary(task);
    if (!content) return;
    results.push({
      delegationId,
      number: task.number,
      content,
      questionId: question ? task.id : undefined,
    });
    waitForPause();
  }

  // 두 화자의 자막이 이어지는 동안에는 Codex 결과와 질문을 잠시 미룸
  function waitForPause() {
    if (!results.length) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      const result = results.shift();
      if (!result) return;
      const kind = result.questionId ? '확인 질문' : '결과 안내';
      append(
        result.delegationId,
        result.content,
        `작업 위임 #${result.number} · ${kind} 전달`,
        result.questionId,
      );
      waitForPause();
    }, 650);
  }

  function stop() {
    clearTimeout(timer);
    results.length = 0;
    delegations.clear();
  }

  function send(delegationId: string, [task, ...changed]: TaskReport[]) {
    if (!task) return;
    for (const previous of changed) {
      delegations.delete(previous.id);
      closeQuestion(previous.id);
    }
    onTaskUpdate(task); // 실행 준비 중 발생한 오류도 같은 경로로 안내한다.
    if (task.selectedExecutor === 'codex') return;

    // 정정이나 보충으로 대체된 작업도 cancelled 상태이므로 변경 사유까지 확인
    const cancelled =
      task.status === 'completed' &&
      changed.some(
        (previous) =>
          previous.status === 'cancelled' &&
          previous.changedBy?.number === task.number &&
          previous.changedBy.intent === 'cancel',
      );
    const question = task.status === 'clarifying' ? task.question : undefined;
    const content = cancelled ? '작업 취소 완료' : (question ?? task.statusAnswer);
    if (!content) return;

    const kind = cancelled ? '취소 안내' : question ? '확인 질문' : '상태 안내';
    const label = `작업 위임 #${task.number} · ${kind} 전달`;
    append(delegationId, content, label, question ? task.id : undefined);
  }

  function append(delegationId: string, content: string, label: string, questionId?: string) {
    const eventId = crypto.randomUUID();
    const event: CommentaryAppendEvent = {
      type: 'session.commentary.append', // GPT-Live 결과 이벤트 append
      event_id: eventId,
      delegation_id: delegationId,
      content: questionId ? `확인 질문\n${content}` : content, // Codex 확인 질문은 별도로 표시
    };
    try {
      channel.send(JSON.stringify(event));
      pending.set(eventId, { questionId, label, closed: false });
    } catch {
      log(`${label} 실패`);
    }
  }

  function handle(event: CommentaryAppendedEvent | ErrorEvent) {
    const eventId =
      event.client_event_id ?? (event.type === 'error' && event.error?.client_event_id);
    if (!eventId) return false;
    const feedback = pending.get(eventId);
    if (!feedback) return false;
    pending.delete(eventId);
    if (feedback.closed) return true;

    if (event.type === 'error') {
      log(`${feedback.label} 실패`);
    } else {
      // 확인 질문만 새 답변을 기다림
      if (feedback.questionId && (!lastQuestion || event.start_ms >= lastQuestion.startMs)) {
        lastQuestion = { id: feedback.questionId, startMs: event.start_ms };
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
  };
}
