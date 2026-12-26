import type { ScreenApproval, ScreenDecision } from '../../app/lib/status/computerUse';

export async function askScreenInWindow(
  request: ScreenApproval,
  signal: AbortSignal,
): Promise<ScreenDecision> {
  const { showApproval } = await import('../approval/window.ts');
  // 이 창에 제안된 입력 종류와 창 번호만 허용. 좌표와 입력 내용은 Main에서 유지.
  return showApproval(request, signal, { width: 500, maxHeight: 680 }, (value) => {
    if (!value || typeof value !== 'object' || !('kind' in value)) return;
    const { input } = request;
    const index = 'windowIndex' in value ? value.windowIndex : undefined;
    if ('windows' in input) {
      if (value.kind !== 'keyboard' || typeof index !== 'number' || !Number.isInteger(index))
        return;
      if (index < 0 || index >= input.windows.length) return;
      return { kind: 'keyboard', windowIndex: index };
    }
    if (index !== undefined) return;
    if (value.kind === 'pointer') return { kind: 'pointer' };
    if (value.kind === 'keyboard' && input.keyboard) return { kind: 'keyboard' };
  });
}
