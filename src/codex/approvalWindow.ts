import { app, BrowserWindow, screen, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ApprovalDecision, CodexApproval } from '../../app/lib/status/codex';

// 음성 패널이 숨겨져 있어도 독립적으로 표시, 현재 작업 중인 창의 포커스를 유지
export function showCodexApproval(
  request: CodexApproval,
  signal: AbortSignal,
): Promise<ApprovalDecision> {
  if (signal.aborted) return Promise.resolve('cancel');
  const devURL = process.env.ELECTRON_RENDERER_URL;
  const url =
    !app.isPackaged && devURL
      ? new URL('approval.html', devURL).href
      : pathToFileURL(join(__dirname, '../renderer/approval.html')).href;
  const win = new BrowserWindow({
    title: 'Soulware · Codex 승인',
    width: 452,
    height: 540,
    frame: false,
    transparent: true,
    resizable: false,
    maximizable: false,
    minimizable: false,
    show: false,
    alwaysOnTop: true,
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
    return event.senderFrame === webContents.mainFrame && event.senderFrame.url === url;
  }

  return new Promise((resolve) => {
    let decision: ApprovalDecision = 'cancel';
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
      const h = Math.min(540, Math.max(220, Math.ceil(height)));
      win.setBounds({
        x: area.x + area.width - 452 - 18,
        y: area.y + area.height - h - 18,
        width: 452,
        height: h,
      });
      win.showInactive();
    });
    webContents.ipc.on('approval:decide', (event, value: unknown) => {
      if (!isApprovalFrame(event) || !win.isVisible() || signal.aborted) return;
      if (value === 'accept' || value === 'decline' || value === 'cancel') {
        decision = value;
        close();
      }
    });
    win.loadURL(url).catch(close);
  });
}
