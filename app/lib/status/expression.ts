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
  let outputTail = '';
  let lastOutputAt = -Infinity;
  let holdUntil = 0;

  // 중립이나 미소가 잠깐 섞여도 표정을 유지한다. 다른 강한 감정으로는 바로 전환한다.
  function react(expression: Expression, now: number) {
    if (now < holdUntil && (expression === 'neutral' || expression === 'relaxed')) return;
    if (expression !== 'neutral') holdUntil = now + (expression === 'relaxed' ? 450 : 800);
    return expression;
  }

  function remember(id: string, type: TranscriptType, text: string) {
    if (typeof id !== 'string' || !id) return;
    const now = performance.now();
    const output = type === 'session.output_transcript.delta';
    // 끼어들면 이전 AI 반응은 버리고, 답변을 시작할 때는 방금 들은 말의 반응을 살린다.
    if (!output && pending.at(-1)?.type !== type) pending.length = 0;
    pending.push({ id, type, time: now });
    if (pending.length > 32) pending.shift();

    // 웃음이 두 자막에 나뉘어도 AI가 실제로 웃는 대목은 판단 결과를 기다리지 않는다.
    if (!output) {
      outputTail = '';
      return;
    }
    const phrase = (now - lastOutputAt < 500 ? outputTail : '') + text;
    lastOutputAt = now;
    outputTail = phrase.slice(-3);
    const laughter =
      /[ㅋㅎ]{2,}|(?:^|[\s!?,.~…])(?:[아푸]?하하+|헤헤+|히히+|하핫|헤헷)(?![가-힣])|😂|🤣/u;
    if (laughter.test(phrase)) {
      outputTail = '';
      pending.splice(0, pending.length - 1);
      return react('happy', now);
    }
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
    const now = performance.now();
    if (now - source.time > 2000) return;
    const answers = event.event.decision?.answers;
    if (!Array.isArray(answers)) return;
    const result = answers.find((answer) => answer?.name === 'expression');
    if (result?.type === 'choice' && isExpression(result.choice)) return react(result.choice, now);
  }

  return { remember, read };
}
