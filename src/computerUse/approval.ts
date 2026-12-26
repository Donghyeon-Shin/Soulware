import type {
  CloseApproval,
  ScreenApproval,
  ScreenDecision,
} from '../../app/lib/status/computerUse';

export function askScreenInWindow(
  request: CloseApproval,
  signal: AbortSignal,
): Promise<'accept' | 'decline' | 'cancel'>;
export function askScreenInWindow(
  request: ScreenApproval,
  signal: AbortSignal,
): Promise<ScreenDecision>;
export async function askScreenInWindow(
  request: ScreenApproval | CloseApproval,
  signal: AbortSignal,
): Promise<ScreenDecision | 'accept'> {
  const { showApproval } = await import('../approval/window.ts');
  if (request.kind === 'closeApp') {
    return showApproval(request, signal, { width: 452, maxHeight: 360 }, (value) =>
      value === 'accept' ? 'accept' : undefined,
    );
  }
  // 이 창에 제안된 입력 종류와 창 번호만 허용. 좌표와 입력 내용은 Main에서 유지.
  return showApproval(request, signal, { width: 500, maxHeight: 680 }, (value) => {
    if (!value || typeof value !== 'object' || !('kind' in value)) return;
    const { input } = request;
    const index = 'windowIndex' in value ? value.windowIndex : undefined;
    if ('windows' in input) {
      const kind = input.batch ? 'batch' : 'keyboard';
      if (value.kind !== kind || typeof index !== 'number' || !Number.isInteger(index)) return;
      if (index < 0 || index >= input.windows.length) return;
      return { kind, windowIndex: index };
    }
    if (index !== undefined) return;
    if (input.batch) return value.kind === 'batch' ? { kind: 'batch' } : undefined;
    if (value.kind === 'pointer') return { kind: 'pointer' };
    if (value.kind === 'keyboard' && input.keyboard) return { kind: 'keyboard' };
  });
}
