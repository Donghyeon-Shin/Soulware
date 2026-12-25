import { BrowserWindow } from 'electron';

const size = 88;

// 포인팅 링 창 생성
// 다른 앱 위에서도 가리킬 수 있게 원만 투명한 창에 띄운다.
function openRing(pageURL: string) {
  const ring = new BrowserWindow({
    width: size,
    height: size,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    hasShadow: false,
    alwaysOnTop: true,
    focusable: false,
    skipTaskbar: true,
  });
  ring.setIgnoreMouseEvents(true); // 뒤에 있는 요소를 클릭할 수 있도록 설정
  ring.loadURL(new URL('pointingRing.html', pageURL).href);
  return ring;
}

export function createPointingRing(viewer: BrowserWindow, pageURL: string) {
  let ring: BrowserWindow | undefined;
  let target: Electron.Point | 'cursor' | null = null; // 가리킬 대상 (커서 또는 특정 좌표)
  const contents = viewer.webContents;

  contents.ipc.on('vrm:ring-target', (event, value) => {
    if (event.senderFrame !== contents.mainFrame || contents.getURL() !== pageURL) return;
    if (value === 'cursor' || value === null) target = value;
    else if (Number.isFinite(value?.x) && Number.isFinite(value?.y)) target = value;
  });

  function reset() {
    target = null;
    ring?.hide();
  }
  contents.on('did-start-loading', reset);
  contents.on('render-process-gone', reset);
  viewer.once('closed', () => ring?.destroy());

  return (cursor?: Electron.Point, bounds?: Electron.Rectangle) => {
    if (!target || !cursor || !bounds) {
      if (ring?.isVisible()) ring.hide();
      return;
    }

    // 고정 좌표는 자세와 같은 Viewer 비율을 화면 좌표(DIP)로 변환
    const x = target === 'cursor' ? cursor.x : bounds.x + bounds.width * target.x;
    const y = target === 'cursor' ? cursor.y : bounds.y + bounds.height * target.y;
    const left = Math.round(x - size / 2);
    const top = Math.round(y - size / 2);

    if (!ring) {
      ring = openRing(pageURL);
      ring.once('closed', () => {
        ring = undefined;
        target = null;
      });
    }
    const current = ring.getBounds();
    if (current.x !== left || current.y !== top) ring.setPosition(left, top);
    if (!ring.isVisible() && !ring.webContents.isLoadingMainFrame()) ring.showInactive();
  };
}
