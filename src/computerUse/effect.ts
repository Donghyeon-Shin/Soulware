import { BrowserWindow, globalShortcut, screen } from 'electron';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { PointerAction } from './windowsMouse.ts';

export type InputEffect = {
  action: PointerAction['type'] | 'keyboard' | 'clickInput' | 'preview';
  phase: 'ready' | 'dragging' | 'done';
  point?: Electron.Point;
  escape: boolean;
};

// 화면 전체가 투명한 표시 전용 창. 입력 내용이나 대상 창 이름은 보내지 않음.
export function createInputEffect(
  panel: BrowserWindow,
  pageURL: string,
  pointAt: (point: Electron.Point | null) => void,
) {
  const contents = panel.webContents;
  let overlay: BrowserWindow | undefined;
  let loading: Promise<void> | undefined;
  let preview: AbortController | undefined;
  let hideTimer: NodeJS.Timeout | undefined;
  let current: InputEffect | undefined;

  function hide() {
    preview?.abort();
    clearTimeout(hideTimer);
    current = undefined;
    overlay?.hide();
  }

  function show() {
    if (!current || !overlay || overlay.webContents.isLoadingMainFrame()) return;
    overlay.webContents.send('computer-use:effect', current);
    if (!overlay.isVisible()) overlay.showInactive();
  }

  // 첫 캡처 또는 효과 테스트 때 한 번만 준비.
  function prepare() {
    if (overlay) return loading;
    const win = new BrowserWindow({
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      focusable: false,
      skipTaskbar: true,
      hasShadow: false,
      resizable: false,
      alwaysOnTop: true,
      webPreferences: {
        preload: join(__dirname, '../preload/computerUse.js'),
        sandbox: true,
        contextIsolation: true,
      },
    });
    overlay = win;
    win.setIgnoreMouseEvents(true);
    win.setContentProtection(true);
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event) => event.preventDefault());
    win.webContents.on('did-stop-loading', show);
    win.webContents.on('render-process-gone', () => win.destroy());
    win.once('closed', () => {
      preview?.abort();
      overlay = undefined;
    });
    loading = win.loadURL(new URL('computerUse.html', pageURL).href).catch(() => {
      if (!win.isDestroyed()) win.destroy();
    });
    return loading;
  }

  panel.on('hide', hide);
  panel.on('minimize', hide);
  contents.on('did-start-loading', hide);
  contents.on('render-process-gone', hide);
  panel.once('closed', () => {
    preview?.abort();
    clearTimeout(hideTimer);
    overlay?.destroy();
  });

  function start(
    displayId: number,
    pointer: PointerAction | { type: 'preview'; path: Electron.Point[] } | undefined,
    keyboard: boolean,
    stop: () => void,
  ) {
    if (preview && pointer?.type !== 'preview') throw new Error('효과 테스트가 진행 중이에요.');
    const display = screen.getAllDisplays().find((item) => item.id === displayId);
    if (!display) return;
    prepare();
    clearTimeout(hideTimer);
    const bounds = display.bounds;
    overlay?.setBounds(bounds);
    // 활성 창이 바뀌어도 Esc로 중단할 수 있도록 입력하는 동안만 등록.
    let escape = globalShortcut.register('Escape', stop);
    function releaseEscape() {
      if (escape) globalShortcut.unregister('Escape');
      escape = false;
    }

    function position(physical: Electron.Point) {
      const dip = screen.screenToDipPoint(physical);
      pointAt(dip);
      return { x: dip.x - bounds.x, y: dip.y - bounds.y };
    }

    try {
      current = {
        action: pointer && keyboard ? 'clickInput' : (pointer?.type ?? 'keyboard'),
        phase: 'ready',
        point: pointer && position(pointer.path[0]),
        escape,
      };
      show();
    } catch (error) {
      releaseEscape();
      pointAt(null);
      hide();
      throw error;
    }
    return {
      escape,
      releaseEscape,
      next(gesture?: PointerAction) {
        if (!current) return;
        if (!gesture) pointAt(null);
        current = {
          ...current,
          action: gesture?.type ?? 'keyboard',
          phase: 'ready',
          point: gesture && position(gesture.path[0]),
        };
        show();
      },
      move(point: Electron.Point) {
        if (!current) return;
        current = { ...current, phase: 'dragging', point: position(point) };
        show();
      },
      end(sent: boolean, keepEscape = false) {
        if (!keepEscape) releaseEscape();
        if (pointer || current?.point) pointAt(null);
        if (!sent || !current || !overlay?.isVisible()) return hide();
        current = { ...current, phase: 'done' };
        show();
        // 기존 재캡처 대기 시간 안에 클릭 파동을 마침.
        hideTimer = setTimeout(hide, 190);
      },
    };
  }

  // 대상 좌표만 움직임. 캡처, 모델 분석, Windows 입력 경로는 호출하지 않음.
  async function previewEffect(play: boolean) {
    if (!play) {
      preview?.abort();
      return 'stopped';
    }
    if (preview || (current && current.phase !== 'done')) return 'busy';
    const controller = new AbortController();
    const { signal } = controller;
    const stop = () => controller.abort();
    const escape = (_event: Electron.Event, input: Electron.Input) => {
      if (input.key === 'Escape') stop();
    };
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const { x, y, width, height } = display.bounds;
    const point = (t: number) =>
      screen.dipToScreenPoint({
        x: Math.round(x + width * (0.36 + 0.42 * t)),
        y: Math.round(y + height * (0.28 + 0.24 * Math.sin(t * Math.PI * 0.8))),
      });

    preview = controller;
    clearTimeout(hideTimer);
    contents.on('before-input-event', escape);
    let effect: ReturnType<typeof start>;
    let done = false;
    try {
      await prepare();
      if (signal.aborted) return 'stopped';
      if (!overlay) throw new Error('표시 창을 열지 못했어요.');
      effect = start(display.id, { type: 'preview', path: [point(0)] }, false, stop);
      if (!effect) return 'stopped';
      await delay(1400, undefined, { signal });
      for (let i = 1; i <= 60; i++) {
        await delay(1000 / 30, undefined, { signal });
        const t = i / 60;
        effect.move(point(t * t * (3 - 2 * t)));
      }
      await delay(450, undefined, { signal });
      done = true;
      return 'done';
    } catch (error) {
      if (signal.aborted) return 'stopped';
      throw error;
    } finally {
      preview = undefined;
      contents.removeListener('before-input-event', escape);
      effect?.end(done);
    }
  }
  return { prepare, start, previewEffect, previewing: () => !!preview };
}
