import type {
  ComputerAction,
  ResponseComputerToolCall,
  ResponseOutputItem,
} from 'openai/resources/responses/responses';
import type { InputOffer } from './click.ts';
import type { NavigationTarget, ScreenObservation } from './navigation.ts';

export type ActionPreview =
  | {
      actions: ComputerAction[];
      input?: InputOffer;
      next?: boolean;
      navigation?: NavigationTarget;
      windowTitle?: string;
      before?: ScreenObservation;
    }
  | { error: string };

// Computer Use 동작 제안 Instructions
export const actionInstructions = [
  '사용자의 작업 목표에 맞춰 첨부된 현재 화면에서 가능한 다음 동작을 computer 도구로 제안해.',
  '좌표는 이미지 왼쪽 위가 (0, 0)인 원본 픽셀이야. 첨부한 화면을 사용하고 첫 캡처를 다시 요청하지 마.',
  '마우스는 별도 move 없이 click, double_click, drag, scroll 중 필요한 동작을 바로 제안해. 보조 키는 사용하지 마.',
  'Windows에서 탭·버튼·행 선택은 click, 폴더나 데스크톱 앱의 목록에서 더블 클릭으로 여는 항목은 가운데를 double_click 해. click 두 번으로 쪼개지 마.',
  '드래그는 한 창 안에서 시작점부터 도착점까지 순서대로 path에 담아. 스크롤은 대상 위의 좌표와 거리(px)를 지정해. scroll_y 양수는 아래, scroll_x 양수는 오른쪽이야.',
  '글자 입력은 type, 단축키는 keypress로 제안해. 입력칸을 선택해야 하면 그 위치의 왼쪽 클릭과 입력을 순서대로 제안해.',
  '텍스트에 줄바꿈이나 탭을 섞지 마. 전송이나 실행을 명시적으로 요청한 경우에만 Enter를 별도로 제안해.',
  '화면이 바뀌어야 알 수 있는 다음 단계는 추측하지 마. 사용자가 승인해야 실행되므로 먼저 실행했다고 말하지 마.',
  '대상이 불분명하거나 이미 목표를 달성했다면 도구를 쓰지 말고 한국어로 짧게 설명해.',
].join('\n');

// 한 묶음의 순서와 좌표를 보존, 잘못된 동작을 건너뛰거나 좌표를 보정하지 않음.
export function readActions(
  output: ResponseOutputItem[],
  width: number,
  height: number,
):
  | (ActionPreview & { call?: ResponseComputerToolCall })
  | { screenshotCallId: string }
  | undefined {
  const calls = output.filter((item) => item.type === 'computer_call');
  if (!calls.length) return;

  const actions: ComputerAction[] = [];
  for (const call of calls) {
    if (call.pending_safety_checks?.length) {
      return { error: '추가 안전 확인이 필요해서 동작 제안을 보류했어요.' };
    }
    if (call.status !== 'completed' || !Array.isArray(call.actions) || !call.actions.length) {
      return { error: '동작 목록을 끝까지 받지 못했어요.' };
    }
    for (const action of call.actions) {
      if (!validAction(action, width, height)) {
        return { error: '동작 형식이 잘못됐거나 좌표가 캡처 영역을 벗어났어요.' };
      }
      actions.push(action);
    }
  }
  // 단독 캡처 요청은 화면을 전달하기 위한 중간 단계다.
  if (actions.every((action) => action.type === 'screenshot')) {
    const callId = calls[0].call_id;
    if (calls.length !== 1 || typeof callId !== 'string' || !callId.trim()) {
      return { error: '화면 요청을 확인할 수 없어 동작 제안을 중단했어요.' };
    }
    return { screenshotCallId: callId };
  }
  // 응답에 도구 호출이 여러 개면 하나의 호출에 전체 실행 결과를 연결하지 않는다.
  if (calls.length === 1 && calls[0].call_id) return { actions, call: calls[0] };
  return { actions };
}

function validAction(action: ComputerAction, width: number, height: number) {
  function inside(point: { x: number; y: number }) {
    return (
      Number.isInteger(point?.x) &&
      point.x >= 0 &&
      point.x < width &&
      Number.isInteger(point.y) &&
      point.y >= 0 &&
      point.y < height
    );
  }

  if (!action || typeof action !== 'object') return false;
  if ('keys' in action && action.keys != null) {
    if (
      !Array.isArray(action.keys) ||
      !action.keys.every((key) => typeof key === 'string' && key.trim())
    ) {
      return false;
    }
  }
  switch (action.type) {
    case 'click':
      return (
        inside(action) && ['left', 'right', 'wheel', 'back', 'forward'].includes(action.button)
      );
    case 'double_click':
    case 'move':
      return inside(action);
    case 'scroll':
      return (
        inside(action) && Number.isInteger(action.scroll_x) && Number.isInteger(action.scroll_y)
      );
    case 'drag':
      return Array.isArray(action.path) && action.path.length >= 2 && action.path.every(inside);
    case 'keypress':
      return Array.isArray(action.keys) && action.keys.length > 0;
    case 'type':
      return typeof action.text === 'string' && action.text.length > 0;
    case 'wait':
    case 'screenshot':
      return true;
    default:
      return false;
  }
}
