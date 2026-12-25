import { screen, type BrowserWindow, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';

// 고개를 돌릴 때 양쪽 머리카락이 흔들릴 여백도 포함
const baseWidth = 560;
const baseHeight = 360;

function windowSize(percent: number, area: Electron.Rectangle) {
  const scale = Math.min(percent / 100, area.width / baseWidth, area.height / baseHeight);
  return {
    width: Math.round(baseWidth * scale),
    height: Math.round(baseHeight * scale),
    percent: Math.round(scale * 100),
  };
}

export function desktopWindowOptions() {
  const { workArea } = screen.getPrimaryDisplay();
  // 투명창은 최대 크기로 두고 내부의 아바타만 확대·축소한다.
  const { width, height } = windowSize(200, workArea);
  return {
    width,
    height,
    x: workArea.x,
    y: workArea.y + workArea.height - height,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    alwaysOnTop: true,
    show: false,
  };
}

export function setupDesktopWindow(win: BrowserWindow, pageURL: string) {
  const contents = win.webContents;
  const isViewer = (event: IpcMainEvent | IpcMainInvokeEvent) =>
    event.senderFrame === contents.mainFrame && contents.getURL() === pageURL;

  win.setIgnoreMouseEvents(true);
  win.once('ready-to-show', () => win.showInactive());
  contents.on('did-start-loading', () => win.setIgnoreMouseEvents(true));
  contents.on('render-process-gone', () => win.setIgnoreMouseEvents(true));
  contents.ipc.on('vrm:controls', (event, active) => {
    if (isViewer(event) && typeof active === 'boolean') win.setIgnoreMouseEvents(!active);
  });

  let size = windowSize(100, screen.getPrimaryDisplay().workArea);
  function avatarBounds() {
    const { x, y, height } = win.getContentBounds();
    return { x, y: y + height - size.height, width: size.width, height: size.height };
  }

  contents.ipc.handle('vrm:scale', (event, action) => {
    if (!isViewer(event)) return;
    if (action === 'current') return size;
    if (action !== 'larger' && action !== 'smaller' && action !== 'reset') return;

    const bounds = avatarBounds();
    const next = action === 'reset' ? 100 : size.percent + (action === 'larger' ? 10 : -10);
    const { workArea } = screen.getDisplayMatching(bounds);
    size = windowSize(Math.max(50, Math.min(200, next)), workArea);

    // 화면 밖으로 넘칠 때만 창을 이동하고, 평소에는 왼쪽 아래를 고정한다.
    const bottom = bounds.y + bounds.height;
    const x = Math.max(workArea.x, Math.min(bounds.x, workArea.x + workArea.width - size.width));
    const y = Math.min(workArea.y + workArea.height, Math.max(bottom, workArea.y + size.height));
    if (x !== bounds.x || y !== bottom) win.setPosition(x, y - win.getContentBounds().height);
    return size;
  });
  return avatarBounds;
}
