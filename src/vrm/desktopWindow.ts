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
  // 작업 표시줄에 빈 여백이 나오지 않게 실제 창도 아바타 크기로 조정
  const { width, height } = windowSize(100, workArea);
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

export function setupDesktopWindow(
  win: BrowserWindow,
  pageURL: string,
  voicePanel?: BrowserWindow,
) {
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

  if (voicePanel) {
    const isOpen = () => voicePanel.isVisible() && !voicePanel.isMinimized();
    const syncPanel = () => {
      if (voicePanel.isDestroyed() || contents.isDestroyed() || contents.getURL() !== pageURL)
        return;
      contents.send('vrm:panel-visible', isOpen());
    };
    contents.ipc.on('vrm:panel', (event, action) => {
      if (!isViewer(event) || voicePanel.isDestroyed()) return;
      if (action === 'current') return syncPanel();
      if (action !== 'toggle') return;
      if (isOpen()) return voicePanel.hide();
      if (voicePanel.isMinimized()) voicePanel.restore();
      voicePanel.show();
    });

    // 패널의 최소화 버튼이나 작업 표시줄로 상태가 바뀌어도 조작바에 반영
    voicePanel.on('show', syncPanel);
    voicePanel.on('hide', syncPanel);
    voicePanel.on('minimize', syncPanel);
    voicePanel.on('restore', syncPanel);

    // 조작바가 사라지면 숨겨 둔 패널을 다시 열 수 있게 설정
    const recoverPanel = () => {
      if (voicePanel.isDestroyed() || voicePanel.isMinimized()) return;
      if (!voicePanel.isVisible()) voicePanel.show();
    };
    contents.on('render-process-gone', recoverPanel);
    win.once('closed', () => {
      voicePanel.removeListener('show', syncPanel);
      voicePanel.removeListener('hide', syncPanel);
      voicePanel.removeListener('minimize', syncPanel);
      voicePanel.removeListener('restore', syncPanel);
      recoverPanel();
    });
  }

  let size = windowSize(100, screen.getPrimaryDisplay().workArea);
  function avatarBounds() {
    const { x, y, height } = win.getContentBounds();
    return { x, y: y + height - size.height, width: size.width, height: size.height };
  }

  function fitWindow() {
    // 왼쪽 아래를 고정하고, 화면 밖으로 넘칠 때만 위치를 보정
    const { x, y, width, height } = avatarBounds();
    const area = screen.getDisplayMatching(win.getContentBounds()).workArea;
    win.setContentBounds({
      x: Math.max(area.x, Math.min(x, area.x + area.width - width)),
      y: Math.max(area.y, Math.min(y, area.y + area.height - height)),
      width,
      height,
    });
  }

  let shrinkTimer: NodeJS.Timeout | undefined;
  win.once('closed', () => clearTimeout(shrinkTimer));

  contents.ipc.handle('vrm:scale', (event, action) => {
    if (!isViewer(event)) return;
    if (action === 'current') return size;
    if (action !== 'larger' && action !== 'smaller' && action !== 'reset') return;

    const bounds = avatarBounds();
    const next = action === 'reset' ? 100 : size.percent + (action === 'larger' ? 10 : -10);
    const { workArea } = screen.getDisplayMatching(bounds);
    size = windowSize(Math.max(50, Math.min(200, next)), workArea);

    // 확대 전에 공간을 확보하고, 축소할 때는 240ms 줌이 끝난 뒤 창을 줄임
    clearTimeout(shrinkTimer);
    if (size.width < win.getContentBounds().width) {
      shrinkTimer = setTimeout(fitWindow, 320);
    } else {
      fitWindow();
    }
    return size;
  });
  return avatarBounds;
}
