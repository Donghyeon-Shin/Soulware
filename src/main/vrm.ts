import { app, BrowserWindow, net, protocol } from 'electron';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'vrm',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
  },
]);

app.whenReady().then(() => {
  const devURL = process.env.ELECTRON_RENDERER_URL;
  const page =
    !app.isPackaged && devURL
      ? new URL('vrm.html', devURL)
      : pathToFileURL(join(__dirname, '../renderer/vrm.html'));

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
    width: 1100,
    height: 550,
    useContentSize: true,
    backgroundColor: '#111618',
    autoHideMenuBar: true,
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.loadURL(page.href);
});

app.on('window-all-closed', () => app.quit());
