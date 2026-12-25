import { app, BrowserWindow, ipcMain } from 'electron';
import { join } from 'node:path';
import { openai } from './openai';

// Electron 애플리케이션 초기화
app.whenReady().then(() => {
  console.info(openai ? '[OpenAI] 클라이언트 초기화 완료' : '[OpenAI] OPENAI_API_KEY 미설정');

  const win = new BrowserWindow({
    width: 510,
    height: 734,
    minWidth: 420,
    minHeight: 610,
    title: 'Soulware',
    frame: false,
    backgroundColor: '#0a0a0a',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
    },
  });

  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  ipcMain.on('window:minimize', () => win.minimize());
  ipcMain.on('window:close', () => win.close());

  const devURL = process.env.ELECTRON_RENDERER_URL;
  if (!app.isPackaged && devURL) win.loadURL(devURL);
  else win.loadFile(join(__dirname, '../renderer/index.html'));
});

app.on('window-all-closed', () => app.quit());
