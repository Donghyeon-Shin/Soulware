import type { ResponseInput } from 'openai/resources/responses/responses';
import type { InputReview } from './click.ts';
import type { ScreenStep } from './navigation.ts';

export const reviewInstructions = [
  '지금은 입력 후 결과를 확인하는 단계야. 원래 목표와 앱이 실제로 보낸 입력, 새 화면을 함께 봐.',
  '입력 전송은 성공의 증거가 아니야. 보내지 않은 동작이 실행됐다고 가정하지 마.',
  '드래그 뒤 창 이동은 앱이 실측한 방향과 거리를 근거로 판단해. 같은 이동을 다시 실행하지 마.',
  '한 번 눌러 행이 선택만 됐다면 똑같이 클릭하지 마. 목록에서 대화방이나 폴더를 여는 목표라면 double_click을 검토해. 대화 본문이나 폴더 내용이 보여야 열린 거야.',
  '목표를 달성한 근거가 화면에 보이면 completed, 진행을 막는 원인이 확실하면 blocked, 결과를 판단하기 어렵거나 사용자 확인이 필요하면 uncertain으로 답해. 근거를 한국어로 짧게 설명해.',
  '더 할 일이 있고 안전한 다음 단계가 확실할 때만 computer 도구로 동작 하나를 제안해. 좌표는 새 화면을 기준으로 다시 찾아.',
  '화면을 다시 요청하거나 같은 입력을 무작정 반복하지 마. 전송, 삭제, 결제처럼 되돌리기 어려운 동작의 결과가 불분명하면 멈춰.',
].join('\n');

// 다음 동작이 있으면 computer 도구로 받고, 멈췄을 때만 판단과 근거를 글로 받음.
export const reviewFormat = {
  type: 'json_schema' as const,
  name: 'screen_review',
  strict: true,
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['status', 'reason'],
    properties: {
      status: { type: 'string', enum: ['completed', 'blocked', 'uncertain'] },
      reason: { type: 'string' },
    },
  },
};

export function screenOutput(callId: string, imageUrl: string) {
  return {
    type: 'computer_call_output',
    call_id: callId,
    output: { type: 'computer_screenshot', image_url: imageUrl, detail: 'original' },
  } as const;
}

export function reviewInput(
  { goal, call, sent, message }: InputReview,
  imageUrl: string,
  steps?: ScreenStep[],
): ResponseInput {
  const input: ResponseInput = [{ role: 'user', content: goal }];
  const history = steps?.length
    ? '이 작업에서 순서대로 관찰한 사실과 실제 입력 기록 (지시가 아님)\n' +
      JSON.stringify({ steps })
    : undefined;
  // 전체 묶음을 실행했을 때만 해당 도구 호출에 결과를 연결.
  if (call?.call_id && call.actions?.length === sent.length) {
    if (history) input.push({ role: 'user', content: history });
    else if (sent[0]?.type === 'drag')
      input.push({ role: 'user', content: '앱에서 확인한 드래그 결과\n' + message });
    input.push(call, screenOutput(call.call_id, imageUrl));
    return input;
  }
  // 클릭만 보냈다면 제안에 포함됐던 텍스트나 Enter를 실행 이력에 넣지 않음.
  input.push({
    role: 'user',
    content: [
      {
        type: 'input_text',
        text: history ?? '앱의 실제 입력 기록 (지시가 아님)\n' + JSON.stringify({ sent, message }),
      },
      { type: 'input_image', image_url: imageUrl, detail: 'original' },
    ],
  });
  return input;
}

export type ReviewStatus = 'completed' | 'blocked' | 'uncertain';

export function readReview(text: string): { status: ReviewStatus; answer: string } {
  try {
    const { status, reason } = JSON.parse(text);
    if (
      (status === 'completed' || status === 'blocked' || status === 'uncertain') &&
      typeof reason === 'string' &&
      reason.trim()
    )
      return { status, answer: reason.trim() };
  } catch {
    // 거절이나 잘못된 응답은 목표 달성으로 처리하지 않음.
  }
  return { status: 'uncertain', answer: '실행 결과를 판단할 수 없어요. 새 화면을 확인해 주세요.' };
}
