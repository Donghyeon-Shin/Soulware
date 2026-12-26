import { BrowserWindow, desktopCapturer, type IpcMainInvokeEvent } from 'electron';

export type CaptureWindow = { id: string; name: string };

async function listWindows() {
  // 목록을 열 때는 모든 창의 이미지를 만들지 않는다.
  const sources = await desktopCapturer.getSources({
    types: ['window'],
    thumbnailSize: { width: 0, height: 0 },
  });
  // Windows의 window:HWND:YY 중 HWND로 패널, 아바타, 승인창 등을 제외한다.
  const own = new Set(
    BrowserWindow.getAllWindows().map((win) => win.getMediaSourceId().split(':')[1]),
  );
  return sources.filter(({ id, name }) => {
    const [type, handle, currentProcess] = id.split(':');
    return type === 'window' && currentProcess === '0' && !own.has(handle) && name.trim();
  });
}

export function setupWindowCapture(
  panel: BrowserWindow,
  pageURL: string,
  isAppFrame: (event: IpcMainInvokeEvent) => boolean,
) {
  const contents = panel.webContents;
  let selected: Electron.DesktopCapturerSource | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;

  function reset() {
    clearTimeout(timeout);
    selected = undefined;
  }

  contents.ipc.handle('capture:list', async (event) => {
    if (!isAppFrame(event)) return [];
    return (await listWindows()).map(({ id, name }) => ({ id, name }));
  });

  contents.ipc.handle('capture:select', async (event, target: CaptureWindow) => {
    reset();
    if (!isAppFrame(event) || typeof target?.id !== 'string') return false;
    // 목록을 본 뒤 창이 닫히거나 다른 문서로 바뀐 경우에는 다시 선택한다.
    const sources = await listWindows();
    if (contents.isDestroyed() || !isAppFrame(event) || !panel.isVisible()) return false;
    selected = sources.find(({ id, name }) => id === target.id && name === target.name);
    if (selected) timeout = setTimeout(reset, 5000);
    return !!selected;
  });

  const ready = () => !!selected && panel.isVisible();
  contents.on('did-start-loading', reset);
  contents.on('render-process-gone', reset);
  panel.on('hide', reset);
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
    reset();
    grant({ video });
  });
  return ready;
}
