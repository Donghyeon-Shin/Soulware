import { nativeImage, screen, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import timers from 'node:timers/promises';
import type {
  ComputerAction,
  ResponseComputerToolCall,
} from 'openai/resources/responses/responses';
import { listWindows, type ScreenFrame, type setupWindowCapture } from './capture.ts';
import type { createInputEffect } from './effect.ts';
import { isAlwaysAllowed } from '../approval/settings.ts';
import { createWindowsKeyboard, keyboardLabel } from './windowsKeyboard.ts';
import { createWindowsMouse, type PointerAction } from './windowsMouse.ts';
import { createWindowsTarget, type WindowTarget } from './windowsTarget.ts';

type StartEffect = ReturnType<typeof createInputEffect>['start'];

export type InputOffer =
  | { id: number; title: string; keyboard?: string; batch?: true }
  | { id: number; windows: string[]; defaultWindowIndex?: number; keyboard: string; batch?: true }
  | { reason: string };

// 중간에 멈추면 frame을 생략하고, 실행 후 화면만 못 받았으면 null.
export type InputResult = {
  message: string;
  frame?: ScreenFrame | null;
  cancelled?: boolean;
  // 새 화면이 없을 때에도 전송된 입력은 기록. 재시도에 키 입력 원문이나 좌표를 남기지 않음.
  sentTypes?: Pick<ComputerAction, 'type'>[];
};

export type InputReview = {
  goal: string;
  call?: ResponseComputerToolCall;
  sent: ComputerAction[];
  message: string;
  windowDelta?: { dx: number; dy: number };
};

function dragReview(delta: InputReview['windowDelta'] | 'resized', sent: string) {
  if (!delta) return { message: sent + ' 같은 창의 위치를 다시 확인하지 못했어요.' };
  if (delta === 'resized')
    return { message: sent + ' 창 크기가 바뀌어 이동 거리를 확정할 수 없어요.' };
  const { dx, dy } = delta;
  const movement = [
    dx && `${dx > 0 ? '오른쪽' : '왼쪽'} ${Math.abs(dx)}px`,
    dy && `${dy > 0 ? '아래' : '위'} ${Math.abs(dy)}px`,
  ]
    .filter(Boolean)
    .join(', ');
  const message = movement
    ? `${sent} 창 크기는 그대로이고 ${movement} 이동했어요.`
    : sent + ' 창 위치와 크기는 그대로예요.';
  return { message, windowDelta: delta };
}

const stopped = '입력을 취소했어요.';
const cancelled = { message: stopped, cancelled: true };

function displayState(display: Electron.Display) {
  const bounds = screen.dipToScreenRect(null, display.bounds);
  const key = [
    display.id,
    display.scaleFactor,
    display.rotation,
    bounds.x,
    bounds.y,
    bounds.width,
    bounds.height,
  ].join('/');
  return { id: display.id, bounds, key };
}

type WindowSnapshot = {
  windows?: WindowTarget[];
  desktop?: WindowTarget;
};

type Capture = {
  id: number;
  expires: number;
  display: ReturnType<typeof displayState>;
  snapshot?: WindowSnapshot;
  review?: InputReview;
};
type InputStep = {
  action: ComputerAction;
  pointer?: PointerAction;
  targets: WindowTarget[];
};
type PendingInput = {
  id: number;
  capture: Capture;
  targets: WindowTarget[];
  steps: InputStep[];
  context?: Pick<InputReview, 'goal' | 'call'>;
  batch: boolean;
  requireForeground: boolean;
};

type InputSource = { event: IpcMainInvokeEvent } | { signal: AbortSignal; automatic: boolean };

function snapshotProblem(
  snapshot: WindowSnapshot | undefined,
  target: WindowTarget,
  steps: InputStep[],
) {
  if (!snapshot?.windows) return '캡처 시점의 창 목록을 가져오지 못해 자동 입력을 중단했어요.';
  const { windows, desktop } = snapshot;
  if (!desktop || target.root !== desktop.root) {
    if (windows.some((win) => win.key === target.key && win.title === target.title)) return;
    return '캡처 시점의 대상 창을 확인할 수 없어 자동 입력을 중단했어요.';
  }

  // 바탕화면은 다른 창 뒤에도 존재. 원래 가려져 있던 아이콘을 대신 누르지 않음.
  const pointer = steps[0]?.pointer;
  if (steps.length !== 1 || (pointer?.type !== 'click' && pointer?.type !== 'double_click'))
    return '바탕화면에서는 클릭이나 더블 클릭을 한 번씩 자동 실행할 수 있어요.';
  if (
    desktop.key !== target.key ||
    desktop.child !== target.child ||
    desktop.title !== target.title
  )
    return '캡처 시점의 바탕화면 아이콘 영역과 달라 자동 입력을 중단했어요.';
  const { x, y } = pointer.path[0];
  const covered = windows.some(
    ({ root, bounds }) =>
      root !== desktop.root &&
      x >= bounds.x &&
      x < bounds.x + bounds.width &&
      y >= bounds.y &&
      y < bounds.y + bounds.height,
  );
  if (covered) return '캡처 시점에 다른 창이 가린 바탕화면 위치라 클릭하지 않았어요.';
}

const pointerNames = {
  click: '왼쪽 클릭',
  double_click: '더블 클릭',
  drag: '드래그',
  scroll: '스크롤',
};

// 명시한 창이 하나면 우선하고, 그 외에는 승인창이 열리기 직전의 활성 창을 제안.
function defaultWindowIndex(
  targets: WindowTarget[],
  isForeground: (target: WindowTarget) => boolean,
  goal = '',
) {
  if (targets.length === 1) return 0;
  const request = goal.toLowerCase();
  const matches = targets.filter(({ title }) => {
    const name = title.trim().toLowerCase();
    const start = request.indexOf(name);
    if (name.length < 2 || start < 0) return false;
    return (
      !/[\p{L}\p{N}]$/u.test(request.slice(0, start)) &&
      /^(?:에서|에|을|를)?(?:[^\p{L}\p{N}]|$)/u.test(request.slice(start + name.length))
    );
  });
  if (matches.length === 1) return targets.indexOf(matches[0]);
  const active = targets.findIndex(isForeground);
  if (active >= 0) return active;
}

// 원본 PNG와 실제 모니터 크기가 맞을 때만 캡처 좌표를 Windows 물리 좌표로 변환.
function toPointer(
  { width, height }: Electron.Size,
  bounds: Electron.Rectangle,
  action: ComputerAction,
): PointerAction | undefined {
  if (
    action.type !== 'click' &&
    action.type !== 'double_click' &&
    action.type !== 'scroll' &&
    action.type !== 'drag'
  )
    return;
  if (action.keys?.length || (action.type === 'click' && action.button !== 'left')) return;
  const points = action.type === 'drag' ? action.path : [action];
  if (!points.length || points.length > 256) return;
  if (Math.abs(width - bounds.width) > 1 || Math.abs(height - bounds.height) > 1) return;
  const path: Electron.Point[] = [];
  for (const { x, y } of points) {
    if (
      !Number.isInteger(x) ||
      !Number.isInteger(y) ||
      x < 0 ||
      x >= Math.min(width, bounds.width) ||
      y < 0 ||
      y >= Math.min(height, bounds.height)
    )
      return;
    const point = { x: bounds.x + x, y: bounds.y + y };
    const previous = path.at(-1);
    if (previous) {
      const dx = point.x - previous.x;
      const dy = point.y - previous.y;
      if (!dx && !dy) continue;
      // 시작점과 끝점만 온 경우에도 중간 위치의 창을 확인하고 순서대로 이동.
      const steps = Math.ceil(Math.hypot(dx, dy) / 32);
      if (path.length + steps > 256) return;
      for (let i = 1; i < steps; i++) {
        path.push({
          x: previous.x + Math.round((dx * i) / steps),
          y: previous.y + Math.round((dy * i) / steps),
        });
      }
    }
    path.push(point);
  }
  if (action.type === 'drag' && path.length < 2) return;
  if (action.type === 'scroll') {
    const { scroll_x: scrollX, scroll_y: scrollY } = action;
    if (
      !Number.isInteger(scrollX) ||
      !Number.isInteger(scrollY) ||
      (!scrollX && !scrollY) ||
      Math.abs(scrollX) > 10000 ||
      Math.abs(scrollY) > 10000
    )
      return;
    return { type: 'scroll', path, scrollX, scrollY };
  }
  return { type: action.type, path };
}

// 드래그는 전체 경로가 패널을 통과해야 한다. 나머지는 해당 위치만 잠시 비움.
function revealPointer(panel: BrowserWindow, pointer: PointerAction) {
  if (!panel.isVisible()) return;
  if (pointer.type === 'drag') {
    panel.setIgnoreMouseEvents(true);
    return () => {
      if (!panel.isDestroyed()) panel.setIgnoreMouseEvents(false);
    };
  }
  const bounds = panel.getBounds();
  const dip = screen.screenToDipPoint(pointer.path[0]);
  const x = dip.x - bounds.x;
  const y = dip.y - bounds.y;
  const { width, height } = bounds;
  const margin = 24; // 영역이 너무 작으면 150% 배율에서 패널이 클릭 대상으로 잡힘.
  const left = Math.max(0, x - margin);
  const right = Math.min(width, x + margin);
  const top = Math.max(0, y - margin);
  const bottom = Math.min(height, y + margin);
  if (left >= right || top >= bottom) return;

  const visible = [
    { x: 0, y: 0, width, height: top },
    { x: 0, y: bottom, width, height: height - bottom },
    { x: 0, y: top, width: left, height: bottom - top },
    { x: right, y: top, width: width - right, height: bottom - top },
  ].filter((rect) => rect.width > 0 && rect.height > 0);
  panel.setShape(visible);
  return () => {
    if (!panel.isDestroyed()) panel.setShape([]);
  };
}

export function setupInput(
  panel: BrowserWindow,
  isAppFrame: (event: IpcMainInvokeEvent) => boolean,
  recapture: ReturnType<typeof setupWindowCapture>['recapture'],
  startEffect?: StartEffect,
  isPreviewFrame = isAppFrame,
) {
  const contents = panel.webContents;
  let windows: ReturnType<typeof createWindowsTarget> | undefined;
  let mouse: ReturnType<typeof createWindowsMouse> | undefined;
  let keyboard: ReturnType<typeof createWindowsKeyboard> | undefined;
  let capture: Capture | undefined;
  let offer: PendingInput | undefined;
  let running: AbortController | undefined;
  let sequence = 0;

  function cancel() {
    offer = undefined;
    if (capture) {
      capture.review = undefined;
      capture.snapshot = undefined;
    }
    running?.abort();
  }

  async function windowsOnDisplay(bounds: Electron.Rectangle) {
    const sources = await listWindows();
    windows ??= createWindowsTarget();
    return sources
      .map((source) => windows!.fromSource(source.id, bounds))
      .filter((target) => target !== undefined);
  }

  function trackCapture(id: number, display: Electron.Display, task: boolean): Capture {
    const state = displayState(display);
    // 모델 응답을 기다리는 동안 다른 창이 같은 위치에 나타날 수 있어 캡처 시점의 창도 보관.
    const snapshot: WindowSnapshot | undefined = task ? {} : undefined;
    // 창 목록이 늦거나 조회에 실패하면 자동 입력을 허용하지 않음.
    if (snapshot) {
      void readSnapshot(state.bounds, snapshot).catch(() => {
        snapshot.windows = undefined;
      });
    }
    return { id, display: state, expires: Date.now() + 90_000, snapshot };
  }

  async function readSnapshot(bounds: Electron.Rectangle, snapshot: WindowSnapshot) {
    windows ??= createWindowsTarget();
    // Electron의 개별 창 목록에서 빠지는 바탕화면은 키보드 대상과 분리.
    const desktop = windows.desktopIcons(bounds);
    snapshot.windows = await windowsOnDisplay(bounds);
    snapshot.desktop = desktop;
  }

  function captured(id: number, display?: Electron.Display, task = false) {
    cancel();
    capture = undefined;
    if (process.platform === 'win32' && display && display.id !== -1) {
      capture = trackCapture(id, display, task);
    }
  }

  function captureProblem(frame: Capture) {
    if (frame !== capture) return stopped;
    if (Date.now() >= frame.expires) return '캡처 후 90초가 지났어요. 다시 캡처해 주세요.';
    const display = screen.getAllDisplays().find((item) => item.id === frame.display.id);
    if (!display || displayState(display).key !== frame.display.key) {
      return '모니터 위치나 해상도, 배율이 바뀌었어요. 다시 캡처해 주세요.';
    }
  }

  // 입력 직후 얻은 화면에서만 한 번 결과를 판단한다.
  function takeReview(id: number): InputReview | undefined {
    if (!capture?.review || capture.id !== id) return;
    const review = capture.review;
    capture.review = undefined;
    if (!captureProblem(capture)) return review;
  }

  async function prepare(
    id: number,
    png: ArrayBuffer,
    actions: ComputerAction[],
    signal?: AbortSignal,
    context?: Pick<InputReview, 'goal' | 'call'>,
    expected?: Pick<WindowTarget, 'root' | 'pid'>,
  ): Promise<InputOffer> {
    offer = undefined;
    if (capture) capture.review = undefined;
    const first = actions[0];
    if (!capture || id !== capture.id)
      return { reason: 'Windows 전체 화면 캡처에서만 입력할 수 있어요.' };
    const frame = capture;
    try {
      const reason = captureProblem(frame);
      if (reason) return { reason };
      windows ??= createWindowsTarget();
      const matches = (target: WindowTarget) =>
        !expected || (target.root === expected.root && target.pid === expected.pid);
      // 수동 미리보기의 실행 버튼은 첫 동작 또는 클릭과 키 입력 한 쌍만 허용.
      const pair = first?.type === 'click' && !!keyboardLabel(actions[1]);
      const sequenceActions = frame.snapshot ? actions : actions.slice(0, pair ? 2 : 1);
      const batch = sequenceActions.length > 1 && !(pair && sequenceActions.length === 2);
      const steps: InputStep[] = [];
      let size: Electron.Size | undefined;
      let fixed: WindowTarget | undefined;
      let label: string | undefined;
      for (const action of sequenceActions) {
        if (action.type === 'type' || action.type === 'keypress') {
          const key = keyboardLabel(action);
          if (!key)
            return { reason: '지원하는 단축키 또는 500자 이내의 한 줄 텍스트만 입력할 수 있어요.' };
          label ??= key;
          steps.push({ action, targets: [] });
          continue;
        }
        if (!size) {
          const image = nativeImage.createFromBuffer(Buffer.from(png));
          if (image.isEmpty()) return { reason: '캡처 이미지를 확인할 수 없어요.' };
          size = image.getSize();
        }
        const pointer = toPointer(size, frame.display.bounds, action);
        if (!pointer)
          return {
            reason:
              '제안한 동작을 실행할 수 없어요. 마우스 동작은 보조 키 없이 화면 안에서만 가능해요.',
          };
        mouse ??= createWindowsMouse();
        const restore = revealPointer(panel, pointer);
        const targets: WindowTarget[] = [];
        try {
          for (const point of pointer.path) {
            const target = windows.at(point);
            if (!target)
              return {
                reason:
                  '해당 위치에서 입력할 외부 창을 찾지 못했어요. 대상 창을 앞으로 가져온 뒤 다시 캡처해 주세요.',
              };
            if (!matches(target)) return { reason: '지정한 앱의 창 밖이라 입력을 중단했어요.' };
            if (targets.length && targets[0].key !== target.key)
              return {
                reason: '한 창 안에서만 드래그할 수 있어요. 경로에 다른 창이 있는지 확인해 주세요.',
              };
            fixed ??= target;
            if (target.key !== fixed.key || target.title !== fixed.title)
              return { reason: '여러 창에 걸친 동작을 한 번에 실행할 수 없어요.' };
            targets.push(target);
          }
        } finally {
          restore?.();
        }
        steps.push({ action, pointer, targets });
      }
      // 같은 화면에 제안된 모든 위치를 먼저 확인. 키 입력만 있으면 기존 창 선택을 유지.
      const targets = fixed
        ? [fixed]
        : (await windowsOnDisplay(frame.display.bounds)).filter(matches);
      if (signal?.aborted || captureProblem(frame)) return { reason: stopped };
      if (!steps.length || !targets.length)
        return { reason: '이 모니터에 입력할 수 있는 창이 없어요.' };
      offer = {
        id: ++sequence,
        capture: frame,
        steps,
        targets,
        context,
        batch,
        requireForeground: !!expected || !steps[0].pointer,
      };
      const info = { id: offer.id, ...(batch ? { batch: true as const } : {}) };
      if (fixed) return { ...info, title: fixed.title, keyboard: label };
      return {
        ...info,
        windows: targets.map((target) => target.title),
        defaultWindowIndex: defaultWindowIndex(targets, windows.isForeground, context?.goal),
        keyboard: label!,
      };
    } catch {
      return { reason: 'Windows에서 입력할 대상을 확인하지 못했어요.' };
    }
  }

  async function execute(
    source: InputSource,
    id: number,
    kind: 'pointer' | 'keyboard' | 'batch',
    windowIndex?: number,
  ): Promise<InputResult> {
    const task = 'signal' in source;
    const automatic = task && source.automatic;
    const alwaysAllow = automatic && isAlwaysAllowed();
    const controller = new AbortController();
    const signal = task ? AbortSignal.any([controller.signal, source.signal]) : controller.signal;
    const currentSource = () =>
      !signal.aborted &&
      (!alwaysAllow || isAlwaysAllowed()) &&
      !panel.isDestroyed() &&
      (task || (isAppFrame(source.event) && panel.isVisible()));
    const ready = () => currentSource() && (task || panel.isFocused());
    if (!ready() || running || !windows || !offer || id !== offer.id) return cancelled;
    const pending = offer;
    const pointer = pending.steps[0].pointer;
    if (!task && pending.capture.snapshot) return cancelled;
    if (
      automatic &&
      !alwaysAllow &&
      (pending.steps.length !== 1 ||
        kind !== 'pointer' ||
        windowIndex !== undefined ||
        !pointer ||
        pointer.type === 'drag')
    ) {
      return { message: '이 동작은 승인이 필요해요.' };
    }
    if (pending.batch !== (kind === 'batch')) return cancelled;
    if (kind !== 'pointer' && kind !== 'keyboard' && kind !== 'batch') return cancelled;
    if (kind === 'pointer' && !pointer) return cancelled;
    if (kind === 'keyboard' && pending.steps.at(-1)?.pointer) return cancelled;
    const steps = kind === 'pointer' ? pending.steps.slice(0, 1) : pending.steps;
    const hasPointer = steps.some((step) => step.pointer);
    if (task && hasPointer && windowIndex !== undefined) return cancelled;
    const index = hasPointer ? 0 : windowIndex;
    if (index === undefined || !Number.isInteger(index)) return cancelled;
    const target = pending.targets[index];
    if (!target) return cancelled;
    offer = undefined;
    running = controller;
    const stop = () => controller.abort();
    let effect: ReturnType<StartEffect>;
    let releaseEscape: (() => void) | undefined;
    let restorePanel: (() => void) | undefined;
    let sentMessage = '';
    const sent: ComputerAction[] = [];
    const sentTypes = () => sent.map(({ type }) => ({ type }));
    function interrupted(message: string): InputResult {
      if (signal.aborted) return cancelled;
      if (!sent.length) return { message };
      return {
        message: `동작 ${steps.length}개 중 ${sent.length}개를 보낸 뒤 멈췄어요. ${message}`,
        sentTypes: sentTypes(),
      };
    }
    const escape = (event: Electron.Event, input: Electron.Input) => {
      if (input.key === 'Escape') {
        event.preventDefault();
        stop();
      }
    };
    try {
      const problem = captureProblem(pending.capture);
      if (problem) return { message: problem };
      if (!task) panel.once('blur', stop);
      panel.once('hide', stop);
      panel.once('minimize', stop);
      contents.on('before-input-event', escape);
      effect = startEffect?.(pending.capture.display.id, pointer, kind === 'keyboard', stop);
      if ((automatic || pending.batch) && !effect?.escape)
        return { message: 'Esc 중지 단축키를 등록할 수 없어 입력을 중단했어요.' };
      await timers.setTimeout(800, undefined, { signal });
      if (!ready()) return cancelled;
      if (automatic) {
        const message = snapshotProblem(pending.capture.snapshot, target, steps);
        if (message) return { message };
      }
      if (automatic && pending.requireForeground && !windows.isForeground(target))
        return { message: '앱이 더 이상 맨 앞에 없어 자동 입력을 중단했어요.' };
      // 입력을 시작하면 패널에서 대상 창으로 포커스가 넘어감.
      panel.removeListener('blur', stop);
      for (const [i, step] of steps.entries()) {
        const { action, pointer: gesture } = step;
        if (i && pending.batch) effect?.next(gesture);
        if (i && gesture) await timers.setTimeout(120, undefined, { signal });
        if (!currentSource()) return interrupted(stopped);
        const problem = captureProblem(pending.capture);
        if (problem) return interrupted(problem);
        // 첫 입력이 끝난 뒤 다른 창으로 넘어갔다면 다시 포커스를 가져오지 않음.
        if (i && task && !windows.isForeground(target))
          return interrupted('대상 창이 더 이상 맨 앞에 없어 입력을 중단했어요.');

        if (gesture) {
          restorePanel = revealPointer(panel, gesture);
          for (const [index, point] of gesture.path.entries()) {
            const current = windows.at(point);
            const expected = step.targets[index];
            if (current?.key !== expected.key || current.child !== expected.child)
              return interrupted('대상 창이 이동했거나 가려졌어요. 다시 캡처해 주세요.');
            if (current.title !== expected.title)
              return interrupted('대상 창의 제목이 바뀌었어요. 다시 캡처해 주세요.');
          }
          const expected = step.targets[0];
          const active = () => !!windows?.isForeground(target) && currentSource();
          // 커서를 올린 뒤 툴팁이나 다른 창이 나타났으면 그 창을 누르지 않음.
          const canPress = () => {
            const current = windows?.at(gesture.path[0]);
            const needsFocus = i > 0 || (automatic && pending.requireForeground);
            return (
              currentSource() &&
              (!needsFocus || !!windows?.isForeground(target)) &&
              current?.key === expected.key &&
              current.child === expected.child &&
              current.title === expected.title
            );
          };
          if (gesture.type === 'scroll') {
            if (!i && !windows.focus(target))
              return interrupted('스크롤할 창을 활성화하지 못했어요.');
            await timers.setTimeout(60, undefined, { signal });
            const problem = captureProblem(pending.capture);
            if (problem) return interrupted(problem);
            if (!active() || !canPress())
              return interrupted('스크롤 대상이 바뀌어 중단했어요. 다시 캡처해 주세요.');
          }
          const name = pointerNames[gesture.type];
          if (!(await mouse?.run(gesture, signal, active, effect?.move, canPress)))
            return interrupted(`${name} 입력을 완료하지 못했어요. 다시 캡처해 주세요.`);
          sent.push(action);
          sentMessage =
            gesture.type === 'drag' ? '드래그를 한 번 보냈어요.' : `${name}을 한 번 보냈어요.`;
          if (restorePanel) {
            // 클릭에 이어 입력할 때는 키보드 포커스를 확인한 뒤 패널을 복원.
            if (i + 1 < steps.length && !steps[i + 1].pointer) continue;
            await timers.setTimeout(80, undefined, { signal });
          }
        } else {
          keyboard ??= createWindowsKeyboard();
          if (!i && !windows.focus(target))
            return interrupted('선택한 창을 활성화할 수 없어 키보드 입력을 중단했어요.');
          await timers.setTimeout(150, undefined, { signal });
          if (!currentSource()) return interrupted(stopped);
          const problem = captureProblem(pending.capture);
          if (problem) return interrupted(problem);
          // 앱이 직접 보내는 Esc를 중지 요청으로 가로채지 않는다.
          if (action.type === 'keypress' && /^esc(ape)?$/i.test(action.keys.join(''))) {
            if (i !== steps.length - 1) return interrupted('Esc 뒤에는 화면을 다시 확인해야 해요.');
            effect?.releaseEscape();
          }
          let error;
          if (!windows.hasFocus(target))
            error = '대상 창의 포커스를 확인하지 못해 키보드 입력을 중단했어요.';
          else if (!keyboard.send(action))
            error = '키보드 입력을 완료하지 못했어요. 대상 창을 확인해 주세요.';
          if (error) {
            if (!pointer || task) return interrupted(error);
            sentMessage = `클릭은 보냈어요. ${error}`;
            break;
          }
          sent.push(action);
          sentMessage = pointer
            ? '클릭과 키보드 입력을 한 번씩 보냈어요.'
            : '키보드 입력을 한 번 보냈어요.';
        }
        restorePanel?.();
        restorePanel = undefined;
      }
      restorePanel?.();
      restorePanel = undefined;
      capture = undefined;
      if (pending.batch) sentMessage = `동작 ${sent.length}개를 순서대로 보냈어요.`;
      // 자동 조작은 재캡처 중에도 Esc로 중지할 수 있어야 함.
      if (automatic || pending.batch) {
        releaseEscape = effect?.releaseEscape;
        effect?.end(true, true);
      } else effect?.end(true);
      effect = undefined;
      const next = await recapture(pending.capture.display.id, signal, task);
      if (task && signal.aborted) return cancelled;
      if (!next || !currentSource())
        return { message: sentMessage, frame: null, sentTypes: sentTypes() };
      capture = trackCapture(next.frame.id, next.display, task);
      if (pending.context) {
        const result =
          steps.length === 1 && pointer?.type === 'drag'
            ? dragReview(windows.measureMove(target), sentMessage)
            : { message: sentMessage };
        capture.review = { ...pending.context, sent, ...result };
      }
      return { message: sentMessage, frame: next.frame };
    } catch {
      if (task && signal.aborted) return cancelled;
      if (pending.batch && sent.length < steps.length)
        return interrupted('입력을 완료하지 못했어요. 다시 캡처해 주세요.');
      if (sentMessage) return { message: sentMessage, frame: null, sentTypes: sentTypes() };
      if (signal.aborted) return cancelled;
      return { message: '입력을 완료하지 못했어요. 다시 캡처해 주세요.' };
    } finally {
      running = undefined;
      panel.removeListener('blur', stop);
      panel.removeListener('hide', stop);
      panel.removeListener('minimize', stop);
      contents.removeListener('before-input-event', escape);
      restorePanel?.();
      releaseEscape?.();
      effect?.end(false);
    }
  }

  // 자동 실행 여부는 Main만 정한다. 미리보기 IPC는 실행 방식과 창 번호만 받음.
  const inputs = {
    captured,
    prepare,
    takeReview,
    cancel,
    busy: () => !!running || !!offer || !!capture?.review,
    runInput(
      event: IpcMainInvokeEvent,
      id: number,
      kind: 'pointer' | 'keyboard',
      windowIndex?: number,
    ) {
      return execute({ event }, id, kind, windowIndex);
    },
    runTaskInput(
      id: number,
      kind: 'pointer' | 'keyboard' | 'batch',
      windowIndex: number | undefined,
      signal: AbortSignal,
      automatic: boolean,
    ) {
      return execute({ signal, automatic }, id, kind, windowIndex);
    },
  };

  contents.ipc.handle('capture:run-input', (event, id, kind, windowIndex) => {
    if (!isPreviewFrame(event)) return cancelled;
    return inputs.runInput(event, id, kind, windowIndex);
  });
  return inputs;
}
