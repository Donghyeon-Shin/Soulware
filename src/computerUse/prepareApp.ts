import { screen } from 'electron';
import { setTimeout as delay } from 'node:timers/promises';
import type { TaskAnalysis } from '../task/types';
import { createWindowsApp, type AppWindow } from './windowsApp.ts';

let windows: ReturnType<typeof createWindowsApp> | undefined;

export type ReadyApp = {
  displayId: number;
  action: string;
  foreground: (afterInput: boolean) => AppWindow | undefined;
};

// 창을 준비할 때 고른 모니터와 프로세스에만 이후의 화면 작업을 허용한다.
export async function prepareApp(
  names: readonly string[],
  signal: AbortSignal,
  useForeground: boolean,
  windowAction: TaskAnalysis['windowAction'],
): Promise<
  ReadyApp | { action: string; result: string } | { error: string } | { question: string }
> {
  signal.throwIfAborted();
  if (process.platform !== 'win32') return { error: '앱 창 제어는 Windows에서만 지원해요.' };
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const bounds = screen.dipToScreenRect(null, display.bounds);
  const api = (windows ??= createWindowsApp());
  const { windows: matches, running } = api.find(names, bounds);
  if (!matches.length) {
    return {
      error: running
        ? '앱은 실행 중이지만 표시할 창이 없어요. 트레이 등에서 창을 열고 다시 알려 주세요.'
        : '실행 중인 앱 창을 찾지 못했어요. 앱을 열고 다시 알려 주세요.',
    };
  }

  // 여러 창 중 하나를 고르는 확인 질문에 답했을 때만 사용자가 앞에 둔 창을 쓴다.
  const target =
    matches.length === 1 ? matches[0] : useForeground && matches.find((w) => w.foreground);
  if (!target) return { question: '창이 여러 개야. 사용할 창을 맨 앞으로 가져온 다음 알려 줄래?' };
  if (!target.onDisplay)
    return { question: '다른 모니터에 창이 있어. 그쪽으로 마우스를 옮기고 알려 줄래?' };

  const { root, pid, minimized, hidden } = target;
  const changed = { error: '대상 창이 닫혔거나 다른 모니터로 이동했어요. 다시 확인해 주세요.' };
  const action = hidden
    ? '숨겨진 창 복원'
    : minimized
      ? '최소화된 창 복원'
      : target.foreground
        ? '전경 창 확인'
        : '창 활성화';
  signal.throwIfAborted();
  if (windowAction !== 'minimize' && (hidden || minimized)) api.restore(root, minimized);

  // Windows가 복원 요청을 비동기로 처리하고 전경 전환을 거부할 수도 있다.
  let requested = false;
  for (let attempt = 0; attempt < 20; attempt++) {
    if (attempt) await delay(60, undefined, { signal });
    signal.throwIfAborted();
    const current = api.inspect(root, bounds);
    if (current?.pid !== pid || !current.onDisplay) return changed;
    // 최소화는 전경으로 가져오지 않고 같은 창이 실제로 숨겨졌는지만 확인한다.
    if (windowAction === 'minimize') {
      if (current.minimized || current.hidden)
        return attempt
          ? { action: '창 최소화 확인', result: `${names[0]} 창을 화면에서 숨겼어요.` }
          : { action: '숨김 상태 확인', result: `${names[0]} 창은 이미 숨겨져 있어요.` };
      if (!attempt && !api.minimize(root)) break;
      continue;
    }
    if (current.hidden || current.minimized) continue;
    if (current.foreground) {
      // 입력으로 새 대화창 등이 열린 경우에도 같은 앱의 전경 창만 이어서 관찰한다.
      function foreground(afterInput: boolean): AppWindow | undefined {
        const handle = afterInput ? api.foreground() : root;
        if (handle !== root && matches.some((w) => w.root === handle)) return;
        const window = api.inspect(handle, bounds, root);
        if (
          window?.pid === pid &&
          window.onDisplay &&
          window.foreground &&
          !window.minimized &&
          !window.hidden
        )
          return window;
      }
      // 최소화 복원 애니메이션 도중에 첫 화면을 읽지 않도록 합성을 기다린다.
      if (minimized || hidden) {
        await delay(180, undefined, { signal });
        if (!foreground(false)) return changed;
      }
      if (windowAction === 'show')
        return { action, result: `${names[0]} 창이 맨 앞에 있는 걸 확인했어요.` };
      return { displayId: display.id, action, foreground };
    }
    if (!requested) {
      api.activate(root);
      requested = true;
    }
  }
  if (windowAction === 'minimize') return { error: '창이 최소화됐는지 확인하지 못했어요.' };
  return { error: '창을 앞으로 가져오지 못했어요. 직접 창을 활성화한 뒤 다시 알려 주세요.' };
}
