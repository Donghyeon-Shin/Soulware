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
  let target: Electron.Point | null = null;
  let lastTarget: Electron.Point | null = null;
  win.webContents.on('did-finish-load', () => {
    last = undefined;
    lastTarget = null;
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
    const relative = (point: Electron.Point) => ({
      x: (point.x - bounds.x) / bounds.width,
      y: (point.y - bounds.y) / bounds.height,
    });
    // Computer Use의 목표는 실제 커서와 별개로 창 이동과 크기 변경을 반영한다.
    const nextTarget = target && relative(target);
    if (lastTarget?.x !== nextTarget?.x || lastTarget?.y !== nextTarget?.y) {
      lastTarget = nextTarget;
      win.webContents.send('vrm:pointing-target', nextTarget);
    }

    const position = relative(cursor);
    if (last?.x === position.x && last.y === position.y) return;
    last = position;
    win.webContents.send('vrm:cursor', last);
  }, 1000 / 30);

  win.once('closed', () => clearInterval(timer));
  return (point: Electron.Point | null) => {
    target = point;
  };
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
  const setPointingTarget = trackCursor(win, page.href, getBounds);
  win.loadURL(page.href);
  return Object.assign(win, { setPointingTarget });
}
