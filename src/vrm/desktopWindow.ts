import { BrowserWindow, screen, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';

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
  win.setAlwaysOnTop(true, process.platform === 'win32' ? 'screen-saver' : 'floating');
  win.once('ready-to-show', () => win.showInactive());
  if (process.platform === 'win32') {
    // 다른 앱이 최상단 창을 열면 항상 위 설정이 켜져 있어도 순서가 밀릴 수 있다.
    const raiseAvatar = () => {
      if (win.isDestroyed() || !win.isVisible() || win.isMinimized()) return;
      // 승인창과 포인팅 효과가 먼저 보이도록 한다.
      const overlay = BrowserWindow.getAllWindows().some(
        (other) => other !== win && other.isVisible() && other.isAlwaysOnTop(),
      );
      if (overlay) return;
      if (!win.isAlwaysOnTop()) win.setAlwaysOnTop(true, 'screen-saver');
      win.moveTop();
    };
    win.on('show', raiseAvatar);
    win.on('restore', raiseAvatar);
    const timer = setInterval(raiseAvatar, 1000);
    win.once('closed', () => clearInterval(timer));
  }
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

  // 연속 확대 중에는 창을 매번 늘리지 않고 현재 위치에서 확보 가능한 공간만 미리 쓴다.
  function fitWindow(reserve = false) {
    const bounds = win.getContentBounds();
    const area = screen.getDisplayMatching(bounds).workArea;
    const right = area.x + area.width;
    const x = Math.max(area.x, Math.min(bounds.x, right - size.width));
    const bottom = Math.max(
      area.y + size.height,
      Math.min(bounds.y + bounds.height, area.y + area.height),
    );
    const limit = reserve ? windowSize(200, area) : size;
    const width = Math.min(limit.width, right - x);
    const height = Math.min(limit.height, bottom - area.y);
    const y = bottom - height;
    if (bounds.x !== x || bounds.y !== y || bounds.width !== width || bounds.height !== height)
      win.setContentBounds({ x, y, width, height });
  }

  let fitTimer: NodeJS.Timeout | undefined;
  win.once('closed', () => clearTimeout(fitTimer));
  contents.ipc.on('vrm:scale-finished', (event, width, height) => {
    if (!isViewer(event) || width !== size.width || height !== size.height) return;
    clearTimeout(fitTimer);
    fitWindow();
  });

  contents.ipc.handle('vrm:scale', (event, action) => {
    if (!isViewer(event)) return;
    if (action === 'current') return size;
    if (action !== 'larger' && action !== 'smaller' && action !== 'reset') return;

    const next = action === 'reset' ? 100 : size.percent + (action === 'larger' ? 10 : -10);
    const { workArea } = screen.getDisplayMatching(avatarBounds());
    size = windowSize(Math.max(50, Math.min(200, next)), workArea);
    const bounds = win.getContentBounds();
    if (size.width > bounds.width || size.height > bounds.height) fitWindow(true);

    // 렌더러가 로딩 중이거나 재시작해도 큰 투명 창이 남지 않도록 복구한다.
    clearTimeout(fitTimer);
    fitTimer = setTimeout(fitWindow, 1000);
    return size;
  });
  return avatarBounds;
}
