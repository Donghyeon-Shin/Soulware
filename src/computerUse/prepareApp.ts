import { screen } from 'electron';
import { setTimeout as delay } from 'node:timers/promises';
import type { TaskAnalysis } from '../task/types';
import {
  createWindowsApp,
  type AppProcess,
  type AppWindow,
  type CloseResult,
} from './windowsApp.ts';

let windows: ReturnType<typeof createWindowsApp> | undefined;

export type FindApp = (candidate?: AppProcess) => { windows: AppWindow[]; running: boolean };
export type ResolveMissingApp = (
  find: FindApp,
  signal: AbortSignal,
) => Promise<
  | { windows: AppWindow[]; launched: boolean; identified?: boolean }
  | { error: string }
  | { stopped: 'cancelled' }
>;

export type ReadyApp = {
  displayId: number;
  action: string;
  foreground: (afterInput: boolean) => AppWindow | undefined;
  close: () => Promise<CloseResult>;
};

// 창을 준비할 때 고른 모니터와 프로세스에만 이후의 화면 작업을 허용한다.
export async function prepareApp(
  names: readonly string[],
  signal: AbortSignal,
  useForeground: boolean,
  windowAction: TaskAnalysis['windowAction'],
  resolveMissing?: ResolveMissingApp,
): Promise<
  | ReadyApp
  | { action: string; result: string }
  | { error: string }
  | { question: string }
  | { stopped: 'cancelled' }
> {
  signal.throwIfAborted();
  if (process.platform !== 'win32') return { error: '앱 창 제어는 Windows에서만 지원해요.' };
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const bounds = screen.dipToScreenRect(null, display.bounds);
  const api = (windows ??= createWindowsApp());
  const newWindow = windowAction === 'newWindow';
  const launchOnly = newWindow || windowAction === 'open';
  const initial = newWindow ? api.find(names, bounds, true) : api.find(names, bounds);
  let matches = initial.windows;
  let launched = false;
  let identified = false;
  if (newWindow) {
    if (!resolveMissing) return { error: '새 창을 열 수 없어요.' };
    // 브라우저는 같은 프로세스에서 새 창을 열 수 있으므로 기존 창 핸들만 제외한다.
    const existing = new Set(initial.windows.map((window) => window.root));
    const added = (list: AppWindow[]) =>
      list.filter((window) => !window.hidden && !existing.has(window.root));
    const ready = await resolveMissing(() => {
      const windows = added(api.find(names, bounds).windows);
      return { windows, running: windows.length > 0 };
    }, signal);
    signal.throwIfAborted();
    if (!('windows' in ready)) return ready;
    matches = added(ready.windows);
    if (!matches.length) return { error: `${names[0]} 새 창을 확인하지 못했어요.` };
    if (matches.length > 1)
      return { question: '새 창이 여러 개야. 사용할 창을 맨 앞으로 가져온 다음 알려 줄래?' };
  } else if (!matches.length && !initial.running && resolveMissing) {
    const ready = await resolveMissing((candidate) => api.find(candidate ?? names, bounds), signal);
    signal.throwIfAborted();
    if (!('windows' in ready)) return ready;
    matches = ready.windows;
    launched = ready.launched;
    identified = !!ready.identified;
  }
  if (!matches.length) {
    return {
      error: initial.running
        ? '앱은 실행 중이지만 표시할 창이 없어요. 트레이 등에서 창을 열고 다시 알려 주세요.'
        : '실행 중인 앱 창을 찾지 못했어요. 앱을 열고 다시 알려 주세요.',
    };
  }

  // 단순 실행은 이미 앞에 있는 창으로 충분하다. 후속 조작에는 사용자가 선택한 창만 쓴다.
  const target =
    matches.length === 1
      ? matches[0]
      : (windowAction === 'open' || useForeground) && matches.find((w) => w.foreground);
  if (!target) return { question: '창이 여러 개야. 사용할 창을 맨 앞으로 가져온 다음 알려 줄래?' };
  // 앱만 열 때는 다른 모니터에서 전경이 되어도 충분하다. 후속 화면 조작은 원래 모니터로 제한한다.
  if (!launchOnly && !target.onDisplay)
    return { question: '다른 모니터에 창이 있어. 그쪽으로 마우스를 옮기고 알려 줄래?' };

  const { root, pid, contentPid, minimized, hidden } = target;
  const changed = { error: '대상 창이 닫혔거나 다른 모니터로 이동했어요. 다시 확인해 주세요.' };
  const windowActionLabel = launched
    ? '실행 후 전경 창 확인'
    : hidden
      ? '숨겨진 창 복원'
      : minimized
        ? '최소화된 창 복원'
        : target.foreground
          ? '전경 창 확인'
          : '창 활성화';
  const action = identified ? `Codex로 앱 식별 · ${windowActionLabel}` : windowActionLabel;
  signal.throwIfAborted();
  if (windowAction !== 'minimize' && (hidden || minimized)) api.restore(root, minimized);

  // Windows가 복원 요청을 비동기로 처리하고 전경 전환을 거부할 수도 있다.
  let requested = false;
  for (let attempt = 0; attempt < 20; attempt++) {
    if (attempt) await delay(60, undefined, { signal });
    signal.throwIfAborted();
    const current = api.inspect(root, bounds);
    if (
      current?.root !== root ||
      current.pid !== pid ||
      current.contentPid !== contentPid ||
      (!launchOnly && !current.onDisplay)
    )
      return changed;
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
          window.contentPid === contentPid &&
          (launchOnly || window.onDisplay) &&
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
      if (newWindow)
        return {
          action: '새 창 전경 확인',
          result: `${names[0]} 새 창이 맨 앞에 있는 걸 확인했어요.`,
        };
      if (windowAction === 'show' || windowAction === 'open')
        return { action, result: `${names[0]} 창이 맨 앞에 있는 걸 확인했어요.` };
      return {
        displayId: display.id,
        action,
        foreground,
        close: () => api.closeApp(current, bounds, signal),
      };
    }
    if (!requested) {
      api.activate(root);
      requested = true;
    }
  }
  if (windowAction === 'minimize') return { error: '창이 최소화됐는지 확인하지 못했어요.' };
  if (newWindow || launched)
    return {
      question: `${names[0]} ${newWindow ? '새 창' : '창'}이 열렸는데 맨 앞으로 가져오지 못했어. 창을 선택한 뒤 알려 줄래?`,
    };
  return { error: '창을 앞으로 가져오지 못했어요. 직접 창을 활성화한 뒤 다시 알려 주세요.' };
}
