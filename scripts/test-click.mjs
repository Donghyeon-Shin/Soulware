import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mock, test } from 'node:test';

// 실제 DLL과 화면에는 접근하지 않는다. 150% 배율의 왼쪽 보조 모니터를 가정한다.
const display = {
  id: 7,
  scaleFactor: 1.5,
  rotation: 0,
  bounds: { x: -80, y: 0, width: 80, height: 60 },
};
const bounds = { x: -120, y: 0, width: 120, height: 90 };
mock.module('electron', {
  namedExports: {
    screen: { getAllDisplays: () => [display], dipToScreenRect: () => bounds },
    nativeImage: {
      createFromBuffer: () => ({
        isEmpty: () => false,
        getSize: () => ({ width: 120, height: 90 }),
        toBitmap: () => Buffer.alloc(120 * 90 * 4, Buffer.from([30, 60, 90, 255])),
      }),
    },
  },
});

const send = mock.fn((count) => count);
const windows = {
  WindowFromPhysicalPoint: mock.fn(() => 1),
  GetAncestor: () => 2,
  GetWindowThreadProcessId: (_, pid) => (pid[0] = process.pid + 1),
  GetWindowRect: () => 1,
  GetDpiForWindow: () => 144,
  GetWindowTextW: (_, data) => data.write('테스트 창', 'utf16le') / 2,
  GetDC: () => 3,
  ReleaseDC: () => 1,
  GetPixel: () => 0x1e3c5a,
  GetAsyncKeyState: () => 0,
  GetClipCursor: (out) => {
    out.set([-120, 0, 240, 90]);
    return 1;
  },
  GetSystemMetrics: (id) => ({ 23: 0, 76: -120, 77: 0, 78: 360, 79: 90 })[id],
  SendInput: send,
};
mock.module('koffi', {
  defaultExport: {
    load: () => ({
      func: (signature, name) => {
        const key = name ?? signature.match(/__stdcall (\w+)/)[1];
        return (...args) => windows[key](...args);
      },
    }),
    struct: () => ({ size: 40 }),
    pointer: () => {},
  },
});

const { setupClick } = await import('../src/computerUse/click.ts');
const { absoluteAxis } = await import('../src/computerUse/windowsMouse.ts');
const action = { type: 'click', button: 'left', x: 60, y: 45 };
const frame = {};

function setup(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 100 });
  send.mock.resetCalls();
  const panel = Object.assign(new EventEmitter(), { isFocused: () => true, isVisible: () => true });
  let execute;
  panel.webContents = Object.assign(new EventEmitter(), {
    ipc: {
      handle: (_, fn) => {
        execute = fn;
      },
    },
  });
  const clicks = setupClick(panel, (event) => event === frame);
  clicks.captured(3, display);
  const prepare = (first = action) => clicks.prepare(3, new ArrayBuffer(0), [first, action]);
  return { panel, clicks, prepare, execute };
}

test('가상 데스크톱의 양 끝과 음수 좌표도 정확한 픽셀 중앙을 사용한다', () => {
  for (const x of [-1920, -1, 0, 2559]) {
    const value = absoluteAxis(x, -1920, 4480);
    assert.equal(Math.floor((value * 4480) / 65536) - 1920, x);
  }
  assert.equal(absoluteAxis(2560, -1920, 4480), undefined);
});

const winTest = process.platform === 'win32' ? test : test.skip;
winTest('확인 창 없이 첫 클릭만 한 번 전송하고 제안 번호와 캡처를 재사용하지 않는다', async (t) => {
  const { prepare, execute } = setup(t);
  const { id, title } = prepare();
  assert.equal(title, '테스트 창');
  assert.deepEqual(windows.WindowFromPhysicalPoint.mock.calls.at(-1).arguments[0], {
    x: -60,
    y: 45,
  });
  await execute({}, id);
  await execute(frame, { id, x: 42, y: 5 });
  const result = execute(frame, id);
  await execute(frame, id);
  t.mock.timers.tick(799);
  assert.equal(send.mock.callCount(), 0);
  t.mock.timers.tick(1);
  assert.match(await result, /보냈어요/);
  const [count, inputs] = send.mock.calls[0].arguments;
  assert.equal(count, 3);
  assert.deepEqual(
    inputs.map(({ mouse }) => mouse.flags),
    [0xc001, 2, 4],
  );
  assert.equal(inputs[0].mouse.dx, absoluteAxis(-60, -120, 360));
  assert.equal(inputs[0].mouse.dy, absoluteAxis(45, 0, 90));
  await execute(frame, id);
  assert.equal(send.mock.callCount(), 1);
  assert.ok(prepare().reason);
});

winTest(
  '먼저 실행해야 하는 동작을 건너뛰지 않으며 개별 창, 자기 창, 만료된 캡처는 차단한다',
  (t) => {
    const { prepare, clicks } = setup(t);
    for (const first of [
      { type: 'move' },
      { ...action, keys: ['Ctrl'] },
      { ...action, button: 'right' },
      { ...action, x: 120 },
    ]) {
      assert.ok(prepare(first).reason);
    }
    t.mock.method(windows, 'GetWindowThreadProcessId', (_, pid) => (pid[0] = process.pid));
    assert.ok(prepare().reason);
    clicks.captured(3);
    assert.ok(prepare().reason);
    clicks.captured(3, display);
    t.mock.timers.tick(90001);
    assert.match(prepare().reason, /90초/);
  },
);

winTest('중지, Esc, 포커스 상실, 재캡처는 대기 중인 입력을 취소한다', async (t) => {
  const { prepare, execute, panel, clicks } = setup(t);
  for (const cancel of [
    clicks.cancel,
    () => panel.webContents.emit('before-input-event', { preventDefault() {} }, { key: 'Escape' }),
    () => panel.emit('blur'),
    () => clicks.captured(4, display),
  ]) {
    const result = execute(frame, prepare().id);
    await Promise.resolve();
    cancel();
    t.mock.timers.tick(800);
    assert.match(await result, /취소/);
  }
  assert.equal(send.mock.callCount(), 0);
});

winTest('중심점은 그대로이고 주변 8곳 중 두 곳만 달라지면 클릭한다', async (t) => {
  const { prepare, execute } = setup(t);
  t.mock.method(windows, 'GetPixel', (_, x, y) => (x === -72 && y !== 45 ? 0xffffff : 0x1e3c5a));
  const result = execute(frame, prepare().id);
  t.mock.timers.tick(800);
  assert.match(await result, /보냈어요/);
  assert.equal(send.mock.callCount(), 1);
});

winTest('대기 도중 캡처가 만료된 경우에만 90초 경과를 표시한다', async (t) => {
  const { prepare, execute } = setup(t);
  t.mock.timers.tick(89900);
  const result = execute(frame, prepare().id);
  t.mock.timers.tick(800);
  assert.match(await result, /90초/);
  assert.equal(send.mock.callCount(), 0);
});

for (const [name, change, reason] of [
  [
    'DPI 변경',
    () => {
      display.scaleFactor = 1.25;
    },
    /모니터/,
  ],
  ['창 변경', (t) => t.mock.method(windows, 'GetAncestor', () => 4), /대상 창/],
  [
    '창 제목 변경',
    (t) =>
      t.mock.method(windows, 'GetWindowTextW', (_, data) => data.write('다른 창', 'utf16le') / 2),
    /제목/,
  ],
  [
    '중심점 변경',
    (t) =>
      t.mock.method(windows, 'GetPixel', (_, x, y) =>
        x === -60 && y === 45 ? 0xffffff : 0x1e3c5a,
      ),
    /클릭 위치 주변/,
  ],
  [
    '주변 3곳 변경',
    (t) => t.mock.method(windows, 'GetPixel', (_, x) => (x === -72 ? 0xffffff : 0x1e3c5a)),
    /클릭 위치 주변/,
  ],
  ['픽셀 읽기 실패', (t) => t.mock.method(windows, 'GetPixel', () => 0xffffffff), /읽지 못했어요/],
  [
    '보조 키 눌림',
    (t) => t.mock.method(windows, 'GetAsyncKeyState', () => -32768),
    /입력을 완료하지/,
  ],
  ['커서 이동 제한', (t) => t.mock.method(windows, 'GetClipCursor', () => 0), /입력을 완료하지/],
]) {
  winTest('실행 직전 ' + name + ' 시 이유를 표시하고 클릭하지 않는다', async (t) => {
    const { prepare, execute } = setup(t);
    const result = execute(frame, prepare().id);
    await Promise.resolve();
    change(t);
    t.mock.timers.tick(800);
    assert.match(await result, reason);
    assert.equal(send.mock.callCount(), 0);
    display.scaleFactor = 1.5;
  });
}
