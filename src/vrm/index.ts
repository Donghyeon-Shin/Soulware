import { app, BrowserWindow, net, protocol, screen } from 'electron';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { desktopWindowOptions, setupDesktopWindow } from './desktopWindow';
import { createPointingRing } from './pointingRing';

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'vrm',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
  },
]);

function trackCursor(win: BrowserWindow, pageURL: string, getBounds: () => Electron.Rectangle) {
  const updateRing = createPointingRing(win, pageURL);
  let last: Electron.Point | undefined;
  win.webContents.on('did-finish-load', () => {
    last = undefined;
  });

  const timer = setInterval(() => {
    if (!win.isVisible() || win.isMinimized() || win.webContents.getURL() !== pageURL) {
      updateRing();
      return;
    }

    // 커서와 창 모두 같은 단위(DIP)다. 창 밖에서는 0보다 작거나 1보다 커진다.
    const cursor = screen.getCursorScreenPoint();
    const bounds = getBounds();
    if (!bounds.width || !bounds.height) return updateRing();
    // 마우스가 정지해 있어도 가리키는 대상이나 창 위치는 바뀔 수 있다.
    updateRing(cursor, bounds);
    const x = (cursor.x - bounds.x) / bounds.width;
    const y = (cursor.y - bounds.y) / bounds.height;
    if (last?.x === x && last.y === y) return;

    last = { x, y };
    win.webContents.send('vrm:cursor', last);
  }, 1000 / 30);

  win.once('closed', () => clearInterval(timer));
}

export function createVrmWindow(mode: 'desktop' | 'preview', voicePanel?: BrowserWindow) {
  const devURL = process.env.ELECTRON_RENDERER_URL;
  const page =
    !app.isPackaged && devURL
      ? new URL('vrm.html', devURL)
      : pathToFileURL(join(__dirname, '../renderer/vrm.html'));
  const desktop = mode === 'desktop';
  if (desktop) page.searchParams.set('desktop', '1');

  // model 파일 경로
  const model = pathToFileURL(join(__dirname, '../../model/vrm/MANUKA.vrm'));
  protocol.handle('vrm', async (request) => {
    if (request.url !== 'vrm://local/avatar') return new Response(null, { status: 404 });
    const headers = { 'Access-Control-Allow-Origin': page.origin };
    try {
      const file = await net.fetch(model.href);
      return new Response(file.body, { headers, status: file.status });
    } catch {
      return new Response(null, { status: 404, headers });
    }
  });

  // VRM Viewer 창
  const win = new BrowserWindow({
    ...(desktop
      ? desktopWindowOptions()
      : { width: 1100, height: 550, backgroundColor: '#111618' }),
    useContentSize: true,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/vrm.js'),
      sandbox: true,
      contextIsolation: true,
    },
  });
  const getBounds = desktop
    ? setupDesktopWindow(win, page.href, voicePanel)
    : () => win.getContentBounds();
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  trackCursor(win, page.href, getBounds);
  win.loadURL(page.href);
  return win;
}
