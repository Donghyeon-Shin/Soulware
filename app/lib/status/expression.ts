import type { DecisionEvent, DecisionTrigger } from 'openai/resources/live/live';

// VRM 미리보기의 이름과 GPT-Live가 표정을 선택하는 기준을 함께 관리한다.
export const faceOptions = [
  {
    name: 'neutral',
    label: '기본',
    description: '기본. 감정이 뚜렷하지 않은 일상 대화나 질문, 설명을 차분하게 주고받을 때.',
  },
  {
    name: 'relaxed',
    label: '미소',
    description: '미소. 고마움, 다정한 칭찬, 안도감이나 가벼운 장난이 드러날 때.',
  },
  {
    name: 'happy',
    label: '기쁨',
    description: '활짝 웃음. 반가운 소식에 신나거나, 성공을 함께 기뻐하거나, 정말 웃길 때.',
  },
  {
    name: 'sad',
    label: '슬픔',
    description:
      '슬픔. 작은 실망, 서운함, 외로움, 걱정, 상처받은 친구를 위로하는 순간에도 선택한다.',
  },
  {
    name: 'angry',
    label: '화남',
    description:
      '화남. 짜증, 억울함, 무례한 말에 발끈하거나 친구가 겪은 부당한 일에 같이 화가 날 때.',
  },
] as const;

export type Expression = (typeof faceOptions)[number]['name'];
export const defaultExpression: Expression = 'neutral';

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

    // 이번 결과까지의 자막을 비우고 2초 넘게 늦은 표정은 무시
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
