import { nativeImage, screen, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import timers from 'node:timers/promises';
import type { ComputerAction } from 'openai/resources/responses/responses';
import { listWindows, type ScreenFrame, type setupWindowCapture } from './capture.ts';
import { createWindowsKeyboard, keyboardLabel } from './windowsKeyboard.ts';
import { createWindowsMouse } from './windowsMouse.ts';
import { createWindowsTarget, type WindowTarget } from './windowsTarget.ts';

export type InputOffer =
  | { id: number; title: string; keyboard?: string }
  | { id: number; windows: string[]; keyboard: string }
  | { reason: string };

// 입력 전 중단이면 frame을 생략하고, 입력은 보냈지만 화면을 못 받았으면 null이다.
export type InputResult = { message: string; frame?: ScreenFrame | null };

const stopped = '입력을 취소했어요.';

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

type Capture = { id: number; expires: number; display: ReturnType<typeof displayState> };
type PendingInput = {
  id: number;
  capture: Capture;
  targets: WindowTarget[];
  point?: Electron.Point;
  keyboard?: ComputerAction;
};

// 원본 PNG와 실제 모니터 크기가 맞을 때만 캡처 픽셀을 Windows 좌표에 대응시킴.
function clickPoint(png: ArrayBuffer, bounds: Electron.Rectangle, click: Electron.Point) {
  const image = nativeImage.createFromBuffer(Buffer.from(png));
  const { width, height } = image.getSize();
  if (image.isEmpty() || Math.abs(width - bounds.width) > 1 || Math.abs(height - bounds.height) > 1)
    return;
  if (
    !Number.isInteger(click.x) ||
    !Number.isInteger(click.y) ||
    click.x < 0 ||
    click.x >= Math.min(width, bounds.width) ||
    click.y < 0 ||
    click.y >= Math.min(height, bounds.height)
  )
    return;
  return { x: bounds.x + click.x, y: bounds.y + click.y };
}

// 패널의 포커스를 유지하면서 클릭 위치만 잠시 비워 뒤에 있는 창을 찾는다.
function revealClickPoint(panel: BrowserWindow, point: Electron.Point) {
  const bounds = panel.getBounds();
  const dip = screen.screenToDipPoint(point);
  const x = dip.x - bounds.x;
  const y = dip.y - bounds.y;
  const { width, height } = bounds;
  const margin = 24; // 영역이 너무 작으면 150% 배율에서 패널이 클릭 대상으로 잡힌다.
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
    running?.abort();
  }

  function captured(id: number, display?: Electron.Display) {
    cancel();
    capture = undefined;
    if (process.platform === 'win32' && display && display.id !== -1) {
      capture = { id, display: displayState(display), expires: Date.now() + 90_000 };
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

  async function prepare(
    id: number,
    png: ArrayBuffer,
    actions: ComputerAction[],
    signal?: AbortSignal,
  ): Promise<InputOffer> {
    offer = undefined;
    const first = actions[0];
    if (!capture || id !== capture.id)
      return { reason: 'Windows 전체 화면 캡처에서만 입력할 수 있어요.' };
    const frame = capture;
    try {
      const reason = captureProblem(frame);
      if (reason) return { reason };
      windows ??= createWindowsTarget();
      if (first?.type === 'type' || first?.type === 'keypress') {
        const label = keyboardLabel(first);
        if (!label)
          return { reason: '지원하는 단축키 또는 500자 이내의 한 줄 텍스트만 입력할 수 있어요.' };
        const sources = await listWindows();
        if (signal?.aborted || captureProblem(frame)) return { reason: stopped };
        const targets = sources
          .map((source) => windows!.fromSource(source.id, frame.display.bounds))
          .filter((target) => target !== undefined);
        if (!targets.length) return { reason: '이 모니터에 입력할 수 있는 창이 없어요.' };
        offer = { id: ++sequence, capture: frame, targets, keyboard: first };
        return { id: offer.id, windows: targets.map((target) => target.title), keyboard: label };
      }
      if (first?.type !== 'click' || first.button !== 'left' || first.keys?.length) {
        return { reason: '첫 동작이 왼쪽 클릭이나 키보드 입력일 때만 실행할 수 있어요.' };
      }
      const point = clickPoint(png, frame.display.bounds, first);
      if (!point) return { reason: '화면과 캡처 해상도가 달라 클릭할 수 없어요.' };
      mouse ??= createWindowsMouse();
      const restore = revealClickPoint(panel, point);
      let target;
      try {
        target = windows.at(point);
      } finally {
        restore?.();
      }
      if (!target)
        return {
          reason:
            '클릭 위치에서 제목이 있는 외부 창을 찾지 못했어요. 대상 창을 앞으로 가져온 뒤 다시 캡처해 주세요.',
        };
      // 클릭 바로 다음의 입력 한 건만 함께 제안한다. 그 뒤의 Enter 등은 실행하지 않는다.
      const label = keyboardLabel(actions[1]);
      offer = {
        id: ++sequence,
        capture: frame,
        targets: [target],
        point,
        keyboard: label ? actions[1] : undefined,
      };
      return { id: offer.id, title: target.title, keyboard: label };
    } catch {
      return { reason: 'Windows에서 입력할 대상을 확인하지 못했어요.' };
    }
  }

  // 좌표와 입력 내용은 Main에 보관한다. 화면에서는 실행 방식과 창 번호만 선택한다.
  contents.ipc.handle(
    'capture:run-input',
    async (event, id, kind, windowIndex): Promise<InputResult> => {
      if (
        !isAppFrame(event) ||
        !panel.isVisible() ||
        !panel.isFocused() ||
        running ||
        !windows ||
        !offer ||
        id !== offer.id
      )
        return { message: stopped };
      const pending = offer;
      const { point } = pending;
      if (kind !== 'click' && kind !== 'keyboard') return { message: stopped };
      if (kind === 'click' && !point) return { message: stopped };
      if (kind === 'keyboard' && !pending.keyboard) return { message: stopped };
      if (!point && !Number.isInteger(windowIndex)) return { message: stopped };
      const target = pending.targets[point ? 0 : windowIndex];
      if (!target) return { message: stopped };
      offer = undefined;
      const controller = new AbortController();
      running = controller;
      const stop = () => controller.abort();
      let restorePanel: (() => void) | undefined;
      let sentMessage = '';
      const escape = (event: Electron.Event, input: Electron.Input) => {
        if (input.key === 'Escape') {
          event.preventDefault();
          stop();
        }
      };
      try {
        panel.once('blur', stop);
        contents.on('before-input-event', escape);
        await timers.setTimeout(800, undefined, { signal: controller.signal });
        if (
          controller.signal.aborted ||
          !isAppFrame(event) ||
          !panel.isVisible() ||
          !panel.isFocused()
        )
          return { message: stopped };
        const reason = captureProblem(pending.capture);
        if (reason) return { message: reason };
        if (kind === 'keyboard') keyboard ??= createWindowsKeyboard();
        if (point) {
          restorePanel = revealClickPoint(panel, point);
          const current = windows.at(point);
          if (current?.key !== target.key || current.child !== target.child)
            return { message: '대상 창이 이동했거나 가려졌어요. 다시 캡처해 주세요.' };
          if (current.title !== target.title)
            return { message: '대상 창의 제목이 바뀌었어요. 다시 캡처해 주세요.' };
        }
        // 여기부터는 클릭하거나 선택한 창을 활성화하면서 패널이 포커스를 잃음
        panel.removeListener('blur', stop);
        capture = undefined;
        if (point) {
          if (!mouse?.click(point))
            return { message: '클릭 입력을 완료하지 못했어요. 다시 캡처해 주세요.' };
          sentMessage = '왼쪽 클릭을 한 번 보냈어요.';
        } else if (!windows.focus(target)) {
          return { message: '선택한 창을 활성화할 수 없어 키보드 입력을 중단했어요.' };
        }
        if (kind === 'keyboard') {
          await timers.setTimeout(150, undefined, { signal: controller.signal });
          if (!isAppFrame(event) || !panel.isVisible()) return { message: sentMessage || stopped };
          let error;
          if (!windows.hasFocus(target))
            error = '대상 창의 포커스를 확인하지 못해 키보드 입력을 중단했어요.';
          else if (!pending.keyboard || !keyboard?.send(pending.keyboard))
            error = '키보드 입력을 완료하지 못했어요. 대상 창을 확인해 주세요.';
          // 클릭만 전달된 경우에도 변경된 화면을 보여 줌.
          if (error) {
            if (!point) return { message: error };
            sentMessage = `클릭은 보냈어요. ${error}`;
          } else {
            sentMessage = point
              ? '클릭과 키보드 입력을 한 번씩 보냈어요.'
              : '키보드 입력을 한 번 보냈어요.';
          }
        } else if (restorePanel) {
          await timers.setTimeout(80, undefined, { signal: controller.signal });
        }
        restorePanel?.();
        restorePanel = undefined;
        const next = await recapture(pending.capture.display.id, controller.signal);
        if (!next || controller.signal.aborted || !isAppFrame(event) || !panel.isVisible())
          return { message: sentMessage, frame: null };
        capture = {
          id: next.frame.id,
          display: displayState(next.display),
          expires: Date.now() + 90_000,
        };
        return { message: sentMessage, frame: next.frame };
      } catch {
        if (sentMessage) return { message: sentMessage, frame: null };
        const message = controller.signal.aborted
          ? stopped
          : '입력을 완료하지 못했어요. 다시 캡처해 주세요.';
        return { message };
      } finally {
        running = undefined;
        panel.removeListener('blur', stop);
        contents.removeListener('before-input-event', escape);
        restorePanel?.();
      }
    },
  );

  return { captured, prepare, cancel };
}
