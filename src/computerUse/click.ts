import { nativeImage, screen, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import timers from 'node:timers/promises';
import type { ComputerAction } from 'openai/resources/responses/responses';
import { createWindowsMouse, type Pixel } from './windowsMouse.ts';

export type ClickOffer = { id: number; title: string } | { reason: string };

const stopped = '클릭을 취소했어요.';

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
type PendingClick = {
  id: number;
  capture: Capture;
  target: { key: string; title: string };
  point: Electron.Point;
  samples: Pixel[];
};

// 원본 PNG와 실제 모니터 크기가 맞을 때만 캡처 픽셀을 Windows 좌표에 대응시킴.
function clickRegion(png: ArrayBuffer, bounds: Electron.Rectangle, click: Electron.Point) {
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
  const point = { x: bounds.x + click.x, y: bounds.y + click.y };
  const bitmap = image.toBitmap();
  const samples: Pixel[] = [];
  for (const dy of [-12, 0, 12]) {
    for (const dx of [-12, 0, 12]) {
      const x = click.x + dx;
      const y = click.y + dy;
      if (x < 0 || x >= width || y < 0 || y >= height) continue;
      const i = (y * width + x) * 4; // Windows BGRA
      samples.push({
        x: point.x + dx,
        y: point.y + dy,
        b: bitmap[i],
        g: bitmap[i + 1],
        r: bitmap[i + 2],
      });
    }
  }
  return { point, samples };
}

export function setupClick(
  panel: BrowserWindow,
  isAppFrame: (event: IpcMainInvokeEvent) => boolean,
) {
  const contents = panel.webContents;
  let mouse: ReturnType<typeof createWindowsMouse> | undefined;
  let capture: Capture | undefined;
  let offer: PendingClick | undefined;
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

  function prepare(id: number, png: ArrayBuffer, actions: ComputerAction[]): ClickOffer {
    offer = undefined;
    const first = actions[0];
    if (first?.type !== 'click' || first.button !== 'left' || first.keys?.length) {
      return { reason: '첫 동작이 보조 키 없는 왼쪽 클릭일 때만 실행할 수 있어요.' };
    }
    if (!capture || id !== capture.id)
      return { reason: 'Windows 전체 화면 캡처에서만 클릭할 수 있어요.' };
    try {
      const reason = captureProblem(capture);
      if (reason) return { reason };
      const region = clickRegion(png, capture.display.bounds, first);
      if (!region) return { reason: '화면과 캡처 해상도가 달라 클릭할 수 없어요.' };
      mouse ??= createWindowsMouse();
      const target = mouse.targetAt(region.point);
      if (!target)
        return {
          reason:
            '대상 창을 확인할 수 없어요. Soulware가 가리고 있다면 옮긴 뒤 다시 캡처해 주세요.',
        };
      offer = { id: ++sequence, capture, target, ...region };
      return { id: offer.id, title: target.title };
    } catch {
      return { reason: 'Windows에서 클릭 위치를 확인하지 못했어요.' };
    }
  }

  // 실행 버튼이 보낸 일회용 ID만 받는다. 좌표는 Main에서 확인한 값을 사용한다.
  contents.ipc.handle('capture:click-once', async (event, id): Promise<string> => {
    if (
      !isAppFrame(event) ||
      !panel.isVisible() ||
      !panel.isFocused() ||
      running ||
      !mouse ||
      !offer ||
      id !== offer.id
    )
      return stopped;
    const pending = offer;
    offer = undefined;
    const controller = new AbortController();
    running = controller;
    const stop = () => controller.abort();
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
        return stopped;
      const reason = captureProblem(pending.capture);
      if (reason) return reason;
      const pixels = mouse.checkPixels(pending.point, pending.samples);
      const target = mouse.targetAt(pending.point);
      if (target?.key !== pending.target.key)
        return '대상 창이 이동했거나 가려졌어요. 다시 캡처해 주세요.';
      if (target.title !== pending.target.title)
        return '대상 창의 제목이 바뀌었어요. 다시 캡처해 주세요.';
      if (pixels === 'unreadable') return 'Windows에서 클릭 위치의 색상을 읽지 못했어요.';
      if (pixels === 'changed') return '클릭 위치 주변이 캡처와 달라요. 다시 캡처해 주세요.';
      capture = undefined;
      return mouse.click(pending.point)
        ? '왼쪽 클릭을 한 번 보냈어요. 다음 동작은 다시 캡처해 주세요.'
        : '클릭 입력을 완료하지 못했어요. 누른 키나 마우스 버튼을 놓고 다시 캡처해 주세요.';
    } catch {
      return controller.signal.aborted ? stopped : '클릭을 완료하지 못했어요. 다시 캡처해 주세요.';
    } finally {
      running = undefined;
      panel.removeListener('blur', stop);
      contents.removeListener('before-input-event', escape);
    }
  });

  return { captured, prepare, cancel };
}
