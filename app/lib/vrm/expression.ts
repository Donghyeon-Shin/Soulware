import type { DecisionEvent, DecisionTrigger } from 'openai/resources/live/live';

// 표정 옵션
export const faceOptions = [
  { name: 'neutral', label: '기본' },
  { name: 'relaxed', label: '미소' },
  { name: 'happy', label: '기쁨' },
  { name: 'sad', label: '슬픔' },
  { name: 'angry', label: '화남' },
] as const;

export type Expression = (typeof faceOptions)[number]['name'];

export function isExpression(value: unknown): value is Expression {
  return faceOptions.some(({ name }) => name === value);
}

export function createExpressionTracker() {
  type TranscriptType = DecisionTrigger['event_type'];
  const pending: { id: string; type: TranscriptType; time: number }[] = [];

  function remember(id: string, type: TranscriptType) {
    if (typeof id !== 'string' || !id) return;
    // 화자가 바뀌면 이전 화자의 늦은 반응은 건너뛰도록 설정
    if (pending.at(-1)?.type !== type) pending.length = 0;
    pending.push({ id, type, time: performance.now() });
    if (pending.length > 32) pending.shift();
  }

  function read(event: DecisionEvent) {
    if (event.delegation_id != null || event.event?.type !== 'decision.completed') return;
    const index = pending.findIndex(
      ({ id, type }) => id === event.source_event_id && type === event.source_event_type,
    );
    if (index < 0) return;

    // 여러 자막이 한 결과로 합쳐지거나 표정이 뒤
    const source = pending[index];
    pending.splice(0, index + 1);
    if (performance.now() - source.time > 2000) return;
    const answers = event.event.decision?.answers;
    if (!Array.isArray(answers)) return;
    const result = answers.find((answer) => answer?.name === 'expression');
    if (result?.type === 'choice' && isExpression(result.choice)) return result.choice;
  }

  return { remember, read };
}
