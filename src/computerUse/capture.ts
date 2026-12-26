import { BrowserWindow, desktopCapturer, screen, type IpcMainInvokeEvent } from 'electron';
import { setTimeout as delay } from 'node:timers/promises';
import { createScreenReader } from './windowsScreen.ts';

export type CaptureWindow = { id: string; name: string };
export type CaptureTarget = 'screen' | CaptureWindow;
export type ScreenFrame = { id: number; width: number; height: number; rgba: ArrayBuffer };

async function cursorDisplay() {
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: 0, height: 0 },
  });
  // 화면 목록의 순서와 모니터 번호는 다를 수 있음.
  const match = sources.find((source) => source.display_id === String(display.id));
  if (match) return match;
  if (sources.length === 1 && !sources[0].display_id && screen.getAllDisplays().length === 1) {
    return sources[0];
  }
}

export async function listWindows() {
  // 목록을 열 때는 모든 창의 이미지를 만들지 않음.
  const sources = await desktopCapturer.getSources({
    types: ['window'],
    thumbnailSize: { width: 0, height: 0 },
  });
  // Windows의 window:HWND:YY 중 HWND로 패널, 아바타, 승인창 등을 제외.
  const own = new Set(
    BrowserWindow.getAllWindows().map((win) => win.getMediaSourceId().split(':')[1]),
  );
  return sources.filter(({ id, name }) => {
    const [type, handle, currentProcess] = id.split(':');
    return type === 'window' && currentProcess === '0' && !own.has(handle) && name.trim();
  });
}

// Capture Setup
export function setupWindowCapture(
  panel: BrowserWindow,
  pageURL: string,
  isAppFrame: (event: IpcMainInvokeEvent) => boolean,
  captured?: (id: number, display?: Electron.Display, task?: boolean) => void,
) {
  const contents = panel.webContents;
  let selected: Electron.DesktopCapturerSource | undefined;
  let selecting = false;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let captureId = 0;
  let readScreen: ReturnType<typeof createScreenReader> | undefined;
  const excluded: BrowserWindow[] = [];

  function reset() {
    captureId++;
    clearTimeout(timeout);
    timeout = undefined;
    selecting = false;
    selected = undefined;
    for (const win of excluded.splice(0)) {
      if (!win.isDestroyed()) win.setContentProtection(false);
    }
  }

  async function excludeSoulware(signal?: AbortSignal) {
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isContentProtected()) continue;
      win.setContentProtection(true);
      excluded.push(win);
    }
    // Windows는 다음 화면 합성 시점에 제외 설정을 반영.
    await delay(60, undefined, { signal });
  }

  // 음성 위임은 패널을 열지 않아도 같은 모니터에서 입력 결과를 확인한다.
  async function readDisplay(
    displayId: number,
    signal: AbortSignal,
    mode: 'initial' | 'preview' | 'task',
  ) {
    const stopped = () => signal.aborted || (mode === 'preview' && !panel.isVisible());
    if (stopped()) return;
    reset();
    const id = captureId;
    try {
      if (mode !== 'initial') await delay(240, undefined, { signal });
      if (id !== captureId || stopped()) return;
      await excludeSoulware(signal);
      if (id !== captureId || stopped()) return;
      const display = screen.getAllDisplays().find((item) => item.id === displayId);
      if (!display) return;
      const bounds = screen.dipToScreenRect(null, display.bounds);
      readScreen ??= createScreenReader();
      const rgba = readScreen(bounds);
      if (!rgba) return;
      return { display, frame: { id, width: bounds.width, height: bounds.height, rgba } };
    } finally {
      if (id === captureId) reset();
    }
  }

  contents.ipc.handle('capture:list', async (event) => {
    if (!isAppFrame(event)) return [];
    return (await listWindows()).map(({ id, name }) => ({ id, name }));
  });

  contents.ipc.handle('capture:select', async (event, target: CaptureTarget) => {
    if (!isAppFrame(event) || !panel.isVisible()) return false;
    if (target !== 'screen' && typeof target?.id !== 'string') return false;
    reset();
    const id = captureId;
    selecting = true;
    try {
      captured?.(id);
      const source =
        target === 'screen'
          ? await cursorDisplay()
          : (await listWindows()).find(
              (item) => item.id === target.id && item.name === target.name,
            );
      if (
        !source ||
        id !== captureId ||
        contents.isDestroyed() ||
        !isAppFrame(event) ||
        !panel.isVisible()
      )
        return false;
      if (target === 'screen') await excludeSoulware();
      if (id !== captureId) return false;
      selected = source;
      timeout = setTimeout(reset, 5000);
      return id;
    } catch {
      if (id === captureId) reset();
      return false;
    } finally {
      if (id === captureId) selecting = false;
    }
  });

  contents.ipc.handle('capture:finish', (event, id: number) => {
    if (isAppFrame(event) && id === captureId) reset();
  });

  const ready = () => !!selected && panel.isVisible();
  contents.on('did-start-loading', reset);
  contents.on('render-process-gone', reset);
  panel.on('hide', reset);
  panel.once('closed', reset);
  contents.session.setDisplayMediaRequestHandler((request, grant) => {
    if (
      contents.isDestroyed() ||
      request.frame !== contents.mainFrame ||
      request.frame.url !== pageURL ||
      !request.userGesture ||
      !request.videoRequested ||
      request.audioRequested ||
      !ready()
    )
      return grant(null);
    const video = selected;
    if (captured && video?.id.startsWith('screen:')) {
      // cursorDisplay에서 허용한 단일 모니터는 display_id가 비어도 좌표를 연결.
      const displays = screen.getAllDisplays();
      const display =
        !video.display_id && displays.length === 1
          ? displays[0]
          : displays.find((item) => String(item.id) === video.display_id);
      captured(captureId, display);
    }
    // 권한은 한 번만 사용하고, 첫 프레임을 복사한 후에 창 제외를 해제.
    selected = undefined;
    clearTimeout(timeout);
    timeout = setTimeout(reset, 9000);
    grant({ video });
  });
  return {
    ready,
    busy: () => selecting || !!timeout,
    async captureForTask(signal: AbortSignal, forInput: boolean, displayId?: number) {
      const id = displayId ?? screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).id;
      const result = await readDisplay(id, signal, 'initial');
      if (result && forInput && !signal.aborted) captured?.(result.frame.id, result.display, true);
      return result?.frame;
    },
    // 입력 후에는 마우스가 다른 모니터로 이동해도 원래 화면을 유지.
    recapture: (displayId: number, signal: AbortSignal, task = false) =>
      readDisplay(displayId, signal, task ? 'task' : 'preview'),
  };
}
