import { app, BrowserWindow, screen, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { CodexApproval } from '../../app/lib/status/codex';
import type { CloseApproval, ScreenApproval } from '../../app/lib/status/computerUse';

// 요청마다 별도 창을 열고, 허용 응답은 해당 요청을 만든 쪽에서 검증한다.
export function showApproval<T>(
  request: CodexApproval | ScreenApproval | CloseApproval,
  signal: AbortSignal,
  { width, maxHeight }: { width: number; maxHeight: number },
  readAcceptance: (value: unknown) => T | undefined,
): Promise<T | 'cancel' | 'decline'> {
  if (signal.aborted) return Promise.resolve('cancel');
  const devURL = process.env.ELECTRON_RENDERER_URL;
  const url =
    !app.isPackaged && devURL
      ? new URL('approval.html', devURL).href
      : pathToFileURL(join(__dirname, '../renderer/approval.html')).href;
  const win = new BrowserWindow({
    title: 'Soulware · 작업 승인',
    width,
    height: maxHeight,
    frame: false,
    transparent: true,
    resizable: false,
    maximizable: false,
    minimizable: false,
    show: false,
    skipTaskbar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/approval.js'),
      sandbox: true,
      contextIsolation: true,
      autoplayPolicy: 'no-user-gesture-required',
    },
  });
  const { webContents } = win;
  webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  webContents.on('will-navigate', (event) => event.preventDefault());

  function isApprovalFrame(event: IpcMainEvent | IpcMainInvokeEvent) {
    return (
      event.sender === webContents &&
      event.senderFrame === webContents.mainFrame &&
      event.senderFrame.url === url
    );
  }

  return new Promise((resolve) => {
    let decision: T | 'cancel' | 'decline' = 'cancel';
    const close = () => {
      if (!win.isDestroyed()) win.destroy();
    };
    const timer = setTimeout(close, 90_000);
    signal.addEventListener('abort', close, { once: true });
    win.once('closed', () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', close);
      resolve(decision);
    });
    webContents.once('render-process-gone', close);
    webContents.ipc.handle('approval:read', (event) => {
      if (isApprovalFrame(event)) return request;
    });
    webContents.ipc.on('approval:show', (event, height: number) => {
      if (!isApprovalFrame(event) || win.isVisible() || !Number.isFinite(height)) return;
      const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
      const h = Math.min(maxHeight, area.height - 36, Math.max(220, Math.ceil(height)));
      const w = Math.min(width, area.width - 36);
      win.setBounds({
        x: area.x + area.width - w - 18,
        y: area.y + area.height - h - 18,
        width: w,
        height: h,
      });
      // 게임처럼 이미 맨 위에 있는 창보다 앞으로 올리되 포커스를 반복해서 빼앗지 않는다.
      win.setAlwaysOnTop(true, process.platform === 'win32' ? 'screen-saver' : 'floating');
      win.show();
      win.moveTop();
      // 전역 단축키를 등록하지 않고 현재 승인창에서만 Enter와 Esc를 받는다.
      win.focus();
    });
    webContents.ipc.on('approval:decide', (event, value: unknown) => {
      if (!isApprovalFrame(event) || !win.isVisible() || !win.isFocused() || signal.aborted) return;
      const choice = value === 'cancel' || value === 'decline' ? value : readAcceptance(value);
      if (choice === undefined) return;
      decision = choice;
      close();
    });
    win.loadURL(url).catch(close);
  });
}
