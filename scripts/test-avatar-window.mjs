import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mock, test } from 'node:test';

// 실제 창을 띄우지 않고 음수 좌표와 위쪽 작업 표시줄이 있는 화면을 가정한다.
const area = { x: -1920, y: 40, width: 1920, height: 1040 };
const display = { workArea: area };
const windows = [];
mock.module('electron', {
  namedExports: {
    BrowserWindow: { getAllWindows: () => windows },
    screen: { getPrimaryDisplay: () => display, getDisplayMatching: () => display },
  },
});
const { desktopWindowOptions, setupDesktopWindow } = await import('../src/vrm/desktopWindow.ts');

function setup(t, position = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  const { x, y, width, height } = desktopWindowOptions();
  let bounds = { x, y, width, height, ...position };
  const changes = [];
  const page = 'http://localhost/vrm.html?desktop=1';
  const event = { senderFrame: {} };
  const ipc = new EventEmitter();
  let scale;
  ipc.handle = (name, handler) => {
    if (name === 'vrm:scale') scale = (action) => handler(event, action);
  };
  const win = Object.assign(new EventEmitter(), {
    visible: false,
    minimized: false,
    top: false,
    isVisible: () => win.visible,
    isMinimized: () => win.minimized,
    isAlwaysOnTop: () => win.top,
    setAlwaysOnTop: t.mock.fn((value) => {
      win.top = value;
    }),
    showInactive: t.mock.fn(() => {
      win.visible = true;
      win.emit('show');
    }),
    moveTop: t.mock.fn(),
    webContents: Object.assign(new EventEmitter(), {
      ipc,
      mainFrame: event.senderFrame,
      getURL: () => page,
    }),
    setIgnoreMouseEvents() {},
    isDestroyed: () => false,
    getContentBounds: () => ({ ...bounds }),
    setContentBounds(next) {
      bounds = { ...next };
      changes.push(bounds);
    },
  });
  windows.push(win);
  const avatar = setupDesktopWindow(win, page);
  t.after(() => {
    win.emit('closed');
    windows.length = 0;
  });
  const finish = (size, sender = event) =>
    ipc.emit('vrm:scale-finished', sender, size.width, size.height);
  return { win, scale, finish, avatar, changes, windowBounds: win.getContentBounds };
}

test('아바타를 포커스 없이 표시하고 Windows에서 최상단 순서를 복구한다', (t) => {
  const { win } = setup(t);
  const windowsMode = process.platform === 'win32';
  assert.deepEqual(win.setAlwaysOnTop.mock.calls[0].arguments, [
    true,
    windowsMode ? 'screen-saver' : 'floating',
  ]);
  t.mock.timers.tick(1000);
  assert.equal(win.moveTop.mock.callCount(), 0);
  win.emit('ready-to-show');
  assert.equal(win.showInactive.mock.callCount(), 1);
  if (!windowsMode) return;
  assert.equal(win.moveTop.mock.callCount(), 1);
  t.mock.timers.tick(1000);
  assert.equal(win.moveTop.mock.callCount(), 2);
  assert.equal(win.setAlwaysOnTop.mock.callCount(), 1);
  win.top = false;
  win.emit('restore');
  assert.deepEqual(win.setAlwaysOnTop.mock.calls[1].arguments, [true, 'screen-saver']);
  assert.equal(win.moveTop.mock.callCount(), 3);
  win.emit('closed');
  t.mock.timers.tick(2000);
  assert.equal(win.moveTop.mock.callCount(), 3);
});

test(
  '최소화·숨김 상태를 유지하고 다른 최상단 창이 보이면 아바타를 올리지 않는다',
  { skip: process.platform !== 'win32' },
  (t) => {
    const { win } = setup(t);
    win.emit('ready-to-show');
    win.minimized = true;
    t.mock.timers.tick(1000);
    win.minimized = false;
    win.visible = false;
    t.mock.timers.tick(1000);
    win.visible = true;
    windows.push({ isVisible: () => true, isAlwaysOnTop: () => true });
    t.mock.timers.tick(1000);
    assert.equal(win.moveTop.mock.callCount(), 1);
    windows.pop();
    t.mock.timers.tick(1000);
    assert.equal(win.moveTop.mock.callCount(), 2);
    assert.equal(win.showInactive.mock.callCount(), 1);
  },
);

test('60ms 간격으로 여섯 번씩 확대·축소해도 각 전환에서 창 크기는 최대 두 번만 바뀐다', (t) => {
  const { scale, finish, avatar, changes, windowBounds } = setup(t);
  const bottom = area.y + area.height;
  assert.deepEqual(windowBounds(), { x: area.x, y: bottom - 360, width: 560, height: 360 });
  for (const [action, percent] of [
    ['larger', 160],
    ['smaller', 100],
  ]) {
    changes.length = 0;
    let size;
    for (let i = 0; i < 6; i++) {
      size = scale(action);
      const { x, y, width, height } = avatar();
      assert.equal(x, area.x);
      assert.equal(y + height, bottom);
      assert.ok(windowBounds().width >= width && windowBounds().height >= height);
      t.mock.timers.tick(60);
    }
    assert.equal(size.percent, percent);
    finish(size);
    assert.ok(changes.length <= 2, `${action} 도중 실제 창 변경 ${changes.length}회`);
    for (const rect of changes) {
      assert.equal(rect.x, area.x);
      assert.equal(rect.y + rect.height, bottom);
    }
    // 작업 표시줄 미리보기에 전환용 여백을 남기지 않는다.
    assert.deepEqual(windowBounds(), avatar());
  }
});

test('이전 크기 또는 다른 창의 완료 알림은 무시하고 마지막 축소가 끝날 때 창을 맞춘다', (t) => {
  const { scale, finish, avatar, windowBounds } = setup(t);
  const initial = windowBounds();
  const old = scale('smaller');
  const latest = scale('smaller');
  finish(old);
  finish(latest, { senderFrame: {} });
  assert.deepEqual(windowBounds(), initial);
  finish(latest);
  assert.deepEqual(windowBounds(), avatar());
  assert.equal(windowBounds().width, 448);
});

test('50~200% 범위를 지키고 전환 중 기본 크기로 돌아와도 이전 완료 신호가 덮어쓰지 않는다', (t) => {
  const { scale, finish, avatar, windowBounds } = setup(t);
  const initial = windowBounds();
  for (let i = 0; i < 8; i++) scale('smaller');
  const min = scale('current');
  assert.deepEqual(min, { width: 280, height: 180, percent: 50 });
  finish(min);
  assert.deepEqual(windowBounds(), avatar());
  for (let i = 0; i < 18; i++) scale('larger');
  const max = scale('current');
  assert.deepEqual(max, { width: 1120, height: 720, percent: 200 });
  finish(scale('reset'));
  finish(max);
  assert.deepEqual(windowBounds(), initial);
  assert.deepEqual(avatar(), initial);
});

test('오른쪽 위 모서리에서는 확대 공간을 확보할 때도 창이 작업 영역을 벗어나지 않는다', (t) => {
  const right = area.x + area.width;
  const { scale, finish, changes, avatar, windowBounds } = setup(t, { x: right - 560, y: area.y });
  const size = scale('larger');
  finish(size);
  for (const { x, y, width, height } of changes) {
    assert.ok(x >= area.x && y >= area.y);
    assert.ok(x + width <= right && y + height <= area.y + area.height);
  }
  assert.deepEqual(avatar(), { x: right - 616, y: area.y, width: 616, height: 396 });
  assert.deepEqual(windowBounds(), avatar());
});

test('렌더러가 완료 알림을 보내지 못해도 임시 여백을 정리한다', (t) => {
  const { scale, avatar, windowBounds } = setup(t);
  scale('larger');
  t.mock.timers.tick(200);
  scale('smaller');
  t.mock.timers.tick(2000);
  assert.deepEqual(windowBounds(), avatar());
  assert.equal(windowBounds().width, 560);
});
