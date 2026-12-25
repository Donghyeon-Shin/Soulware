import type {
  CommentaryAppendEvent,
  CommentaryAppendedEvent,
  ErrorEvent,
} from 'openai/resources/live/live';
import type { TaskReport } from '../../src/task/types';

// 확인 질문과 취소·상태 안내는 같은 음성 채널로 전달
export function createLiveTaskFeedback(channel: RTCDataChannel, log: (message: string) => void) {
  const pending = new Map<string, { questionId?: string; label: string; closed: boolean }>();
  let lastQuestion: { id: string; startMs: number } | undefined;

  function send(delegationId: string, [task, ...changed]: TaskReport[]) {
    if (!task) return;
    for (const previous of changed) closeQuestion(previous.id);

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
    const eventId = crypto.randomUUID();
    const event: CommentaryAppendEvent = {
      type: 'session.commentary.append', // GPT-Live 결과 이벤트 append
      event_id: eventId,
      delegation_id: delegationId,
      content,
    };
    try {
      channel.send(JSON.stringify(event));
      pending.set(eventId, { questionId: question ? task.id : undefined, label, closed: false });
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
      // 확인 질문만 새 답변을 기다린다.
      if (feedback.questionId && (!lastQuestion || event.start_ms >= lastQuestion.startMs)) {
        lastQuestion = { id: feedback.questionId, startMs: event.start_ms };
      }
      log(feedback.label);
    }
    return true;
  }

  function closeQuestion(taskId: string) {
    if (lastQuestion?.id === taskId) lastQuestion = undefined;
    for (const feedback of pending.values()) {
      if (feedback.questionId === taskId) feedback.closed = true;
    }
  }

  return { send, handle, latestQuestion: () => lastQuestion };
}
