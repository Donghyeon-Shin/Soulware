import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mock, test } from 'node:test';
import { setAlwaysAllow } from '../src/approval/settings.ts';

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
    screen: {
      getAllDisplays: () => [display],
      dipToScreenRect: () => bounds,
      screenToDipPoint: ({ x, y }) => ({ x: x / display.scaleFactor, y: y / display.scaleFactor }),
    },
    nativeImage: {
      createFromBuffer: () => ({
        isEmpty: () => false,
        getSize: () => ({ width: 120, height: 90 }),
      }),
    },
  },
});

const send = mock.fn((count) => count);
const sources = mock.fn(async () => [{ id: 'window:2:0' }]);
mock.module('../src/computerUse/capture.ts', { namedExports: { listWindows: sources } });
const windows = {
  K32EnumProcesses: (ids, _size, used) => {
    ids[0] = process.pid + 1;
    used[0] = 4;
    return 1;
  },
  OpenProcess: (_access, _inherit, id) => id,
  CloseHandle: () => 1,
  QueryFullProcessImageNameW: () => 0,
  GetFileVersionInfoSizeW: () => 0,
  EnumWindows: (callback) => callback(2),
  FindWindowExW: () => 0,
  WindowFromPhysicalPoint: mock.fn(() => 1),
  GetAncestor: () => 2,
  GetShellWindow: () => 0,
  GetWindowThreadProcessId: (_, pid) => (pid[0] = process.pid + 1),
  GetClassNameW: () => 0,
  GetWindowRect: (_, bounds) => {
    bounds.set([-120, 0, 0, 90]);
    return 1;
  },
  IsIconic: () => 0,
  IsWindowVisible: () => 0,
  GetWindowLongW: () => 0x40000, // WS_EX_APPWINDOW
  GetWindow: () => 0,
  GetWindowTextLengthW: () => 4,
  DwmGetWindowAttribute: () => 0,
  MonitorFromRect: () => 7,
  MonitorFromWindow: () => 7,
  ShowWindowAsync: () => 1,
  SetForegroundWindow: mock.fn(() => 1),
  GetForegroundWindow: () => 2,
  GetGUIThreadInfo: (_, state) => {
    state.active = 2;
    state.focus = 3;
    return 1;
  },
  GetDpiForWindow: () => 144,
  GetWindowTextW: (_, data) => data.write('테스트 창', 'utf16le') / 2,
  GetAsyncKeyState: () => 0,
  GetDoubleClickTime: () => 500,
  GetPhysicalCursorPos: (out) => {
    const move = mouseEvents().findLast((event) => event?.flags === 0xc001);
    if (!move) return 0;
    out.set([Math.floor((move.dx * 360) / 65536) - 120, Math.floor((move.dy * 90) / 65536)]);
    return 1;
  },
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
    proto: () => {},
    pointer: () => {},
    inout: () => {},
    array: () => {},
  },
});

const { setupInput } = await import('../src/computerUse/click.ts');
const { createWindowsApp } = await import('../src/computerUse/windowsApp.ts');
const { absoluteAxis } = await import('../src/computerUse/windowsMouse.ts');
const action = { type: 'click', button: 'left', x: 60, y: 45 };
const frame = {};

function setup(t, context, isPreviewFrame) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 100 });
  send.mock.resetCalls();
  windows.SetForegroundWindow.mock.resetCalls();
  const panel = Object.assign(new EventEmitter(), {
    isFocused: () => true,
    isVisible: () => true,
    isDestroyed: () => false,
    getBounds: () => ({ x: 100, y: 0, width: 510, height: 734 }),
    setShape: mock.fn(),
    setIgnoreMouseEvents: mock.fn(),
  });
  let execute;
  panel.webContents = Object.assign(new EventEmitter(), {
    ipc: {
      handle: (_, fn) => {
        execute = fn;
      },
    },
  });
  const recapture = t.mock.fn(async () => ({
    display,
    frame: { id: 4, width: 120, height: 90, rgba: new ArrayBuffer(120 * 90 * 4) },
  }));
  const effect = {
    escape: true,
    next: t.mock.fn(),
    move: t.mock.fn(),
    // 종료 시점에 이미 전송 또는 재캡처가 일어났는지 확인한다.
    releaseEscape: t.mock.fn(() => send.mock.callCount()),
    end: t.mock.fn(() => recapture.mock.callCount()),
  };
  const startEffect = t.mock.fn(() => effect);
  const clicks = setupInput(
    panel,
    (event) => event === frame,
    recapture,
    startEffect,
    isPreviewFrame,
  );
  clicks.captured(3, display);
  const prepare = (first = action, ...rest) =>
    clicks.prepare(3, new ArrayBuffer(0), [first, ...rest], undefined, context);
  return {
    panel,
    clicks,
    prepare,
    recapture,
    startEffect,
    effect,
    run: execute,
    execute: async (sender, id, kind = 'pointer', index) =>
      (await execute(sender, id, kind, index)).message,
  };
}

test('가상 데스크톱의 양 끝과 음수 좌표도 정확한 픽셀 중앙을 사용한다', () => {
  for (const x of [-1920, -1, 0, 2559]) {
    const value = absoluteAxis(x, -1920, 4480);
    assert.equal(Math.floor((value * 4480) / 65536) - 1920, x);
  }
  assert.equal(absoluteAxis(2560, -1920, 4480), undefined);
});

const winTest = process.platform === 'win32' ? test : test.skip;
winTest('실행 파일명은 공백과 대소문자를 무시하되 다른 버전과 런처는 구분한다', (t) => {
  const api = createWindowsApp();
  const names = ['star journey™ 2'];
  let file;
  t.mock.method(windows, 'QueryFullProcessImageNameW', (_, __, data, size) => {
    size[0] = data.write(file, 'utf16le') / 2;
    return 1;
  });
  const metadata = t.mock.method(windows, 'GetFileVersionInfoSizeW');
  file = 'D:\\Games\\StarJourney2Launcher.exe';
  assert.equal(api.find(names, bounds).running, false);
  assert.equal(metadata.mock.callCount(), 0);
  file = 'D:\\Games\\StarJourney.exe';
  assert.equal(api.find(names, bounds).running, false);
  file = 'D:\\Games\\StarJourney2.exe';
  assert.equal(api.find(names, bounds).windows[0].root, 2);
});

winTest('스토어 앱은 공용 프레임 내부의 실제 앱 프로세스와 대조한다', (t) => {
  const api = createWindowsApp();
  t.mock.method(
    windows,
    'GetWindowThreadProcessId',
    (root, pid) => (pid[0] = process.pid + (root === 2 ? 2 : 1)),
  );
  t.mock.method(
    windows,
    'GetClassNameW',
    (_, data) => data.write('ApplicationFrameWindow', 'utf16le') / 2,
  );
  t.mock.method(windows, 'FindWindowExW', () => 3);
  t.mock.method(windows, 'QueryFullProcessImageNameW', (_, __, data, size) => {
    size[0] = data.write('C:\\Apps\\Test.exe', 'utf16le') / 2;
    return 1;
  });
  const frame = api.find(['Test'], bounds).windows[0];
  assert.equal(frame.pid, process.pid + 2);
  assert.equal(frame.contentPid, process.pid + 1);
  assert.equal(api.find(['Other'], bounds).windows.length, 0);
});

winTest('숨겨진 독립 앱 창과 최소화된 창의 복원 방식을 구분한다', (t) => {
  const app = createWindowsApp();
  const show = t.mock.method(windows, 'ShowWindowAsync');
  const hidden = app.inspect(2, bounds);
  assert.equal(hidden.hidden, true);
  assert.equal(hidden.minimized, false);
  app.restore(hidden.root, hidden.minimized);
  t.mock.method(windows, 'IsWindowVisible', () => 1);
  t.mock.method(windows, 'IsIconic', () => 1);
  const minimized = app.inspect(2, bounds);
  assert.equal(minimized.hidden, false);
  app.restore(minimized.root, minimized.minimized);
  assert.equal(app.minimize(2), true);
  assert.deepEqual(
    show.mock.calls.map((call) => call.arguments),
    [
      [2, 5],
      [2, 9],
      [2, 6],
    ],
  );
});

winTest('숨은 보조 창, 소유 창, 다른 데스크톱의 창은 표시 후보에서 제외한다', (t) => {
  const app = createWindowsApp();
  for (const [key, value] of [
    ['GetWindowLongW', () => 0],
    ['GetWindowLongW', () => 0x40000 | 0x80],
    ['GetWindowLongW', () => 0x40000 | 0x08000000],
    ['GetWindow', () => 9],
    ['GetWindowRect', () => 1], // 너비와 높이가 모두 0
    ['GetWindowTextLengthW', () => 0],
    [
      'DwmGetWindowAttribute',
      (_, __, out) => {
        out[0] = 1;
        return 0;
      },
    ],
  ]) {
    const fn = t.mock.method(windows, key, value);
    assert.equal(app.inspect(2, bounds), undefined, key);
    fn.mock.restore();
  }
});

winTest('지정된 앱의 PID나 창이 다르면 마우스와 키보드 입력을 제안하지 않는다', async (t) => {
  const { clicks } = setup(t);
  for (const target of [
    { root: 2, pid: process.pid + 2 },
    { root: 3, pid: process.pid + 1 },
  ]) {
    for (const first of [action, textAction]) {
      const offer = await clicks.prepare(
        3,
        new ArrayBuffer(0),
        [first],
        undefined,
        { goal: '입력' },
        target,
      );
      assert.ok(offer.reason);
    }
  }
  assert.equal(send.mock.callCount(), 0);
});
const textAction = { type: 'type', text: '소울' };
const enter = { type: 'keypress', keys: ['ENTER'] };
const doubleClick = { type: 'double_click', x: 60, y: 45, keys: null };
const scroll = { type: 'scroll', x: 60, y: 45, scroll_x: 200, scroll_y: 300 };
const drag = {
  type: 'drag',
  path: [
    { x: 20, y: 45 },
    { x: 100, y: 45 },
  ],
};

function mouseEvents() {
  return send.mock.calls.flatMap(({ arguments: [, inputs] }) => inputs.map((input) => input.mouse));
}

async function advance(t, ...durations) {
  for (const duration of durations) {
    t.mock.timers.tick(duration);
    await Promise.resolve();
    await Promise.resolve();
  }
}

function advanceInput(t) {
  // 효과 대기, 커서 안착, 누름 유지, 더블 클릭 간격·두 번째 누름, 키 입력 대기
  return advance(t, 800, 80, 56, 48, 48, 150);
}

function setupTask(t) {
  const fixture = setup(t, { goal: '화면 탐색' });
  fixture.panel.isVisible = () => false;
  fixture.panel.isFocused = () => false;
  fixture.clicks.captured(3, display, true);
  const controller = new AbortController();
  const runAuto = (id) =>
    fixture.clicks.runTaskInput(id, 'pointer', undefined, controller.signal, true);
  return { ...fixture, controller, runAuto };
}

const secondClick = { ...action, x: 90, y: 20 };
const thirdClick = { ...action, x: 20, y: 70 };

async function prepareBatch(t, actions, goal = '카드를 골라 대상에게 사용해 줘') {
  const fixture = setupTask(t);
  const { clicks, controller } = fixture;
  const offer = await clicks.prepare(3, new ArrayBuffer(0), actions, controller.signal, { goal });
  const runBatch = (automatic = false) =>
    clicks.runTaskInput(offer.id, 'batch', undefined, controller.signal, automatic);
  return { ...fixture, offer, runBatch };
}

// 각 동작의 대기 시간이 달라져도 실제 시간을 기다리지 않는다.
async function finishBatch(t, result) {
  let settled = false;
  const done = () => (settled = true);
  result.then(done, done);
  for (let tick = 0; !settled && tick < 120; tick++) await advance(t, 100);
  assert.ok(settled, '묶음 입력이 끝나지 않았어요.');
  return result;
}

for (const actions of [
  [action, secondClick],
  [action, secondClick, thirdClick, action],
]) {
  winTest(
    `같은 창의 클릭 ${actions.length}개를 순서대로 보내고 마지막에만 재캡처한다`,
    async (t) => {
      const { clicks, offer, runBatch, recapture, startEffect, effect } = await prepareBatch(
        t,
        actions,
      );
      assert.equal(offer.batch, true);
      assert.equal(offer.title, '테스트 창');
      const reply = await finishBatch(t, runBatch());
      const moves = mouseEvents().filter((event) => event.flags === 0xc001);
      assert.deepEqual(
        moves.map(({ dx, dy }) => [dx, dy]),
        actions.map(({ x, y }) => [absoluteAxis(x - 120, -120, 360), absoluteAxis(y, 0, 90)]),
      );
      assert.equal(mouseEvents().filter(({ flags }) => flags === 4).length, actions.length);
      assert.equal(startEffect.mock.callCount(), 1);
      assert.deepEqual(
        effect.next.mock.calls.map(({ arguments: [gesture] }) => gesture.path[0]),
        actions.slice(1).map(({ x, y }) => ({ x: x - 120, y })),
      );
      assert.equal(recapture.mock.callCount(), 1);
      assert.deepEqual(clicks.takeReview(reply.frame.id).sent, actions);
    },
  );
}

winTest('항상 허용에서 클릭과 검색어 입력, Enter를 한 묶음으로 실행한다', async (t) => {
  setAlwaysAllow(true);
  t.after(() => setAlwaysAllow(false));
  const actions = [action, textAction, enter];
  const { clicks, offer, runBatch, recapture } = await prepareBatch(t, actions, '소울 검색해 줘');
  assert.equal(offer.batch, true);
  const reply = await finishBatch(t, runBatch(true));
  assert.deepEqual(
    send.mock.calls.map(({ arguments: [, [first]] }) => first.mouse?.flags ?? first.key.vk),
    [0xc001, 2, 4, 0, 13],
  );
  assert.equal(recapture.mock.callCount(), 1);
  assert.deepEqual(clicks.takeReview(reply.frame.id).sent, actions);
});

winTest('키보드 묶음은 선택된 창에서만 순서대로 실행한다', async (t) => {
  const actions = [textAction, enter];
  const { clicks, offer, controller, runBatch } = await prepareBatch(t, actions, '소울 검색해 줘');
  assert.equal(offer.batch, true);
  assert.deepEqual(offer.windows, ['테스트 창']);
  assert.equal((await finishBatch(t, runBatch())).cancelled, true);
  assert.equal(send.mock.callCount(), 0);
  const result = clicks.runTaskInput(offer.id, 'batch', 0, controller.signal, false);
  const reply = await finishBatch(t, result);
  assert.deepEqual(
    send.mock.calls.map(({ arguments: [, [first]] }) => first.key.vk),
    [0, 13],
  );
  assert.deepEqual(clicks.takeReview(reply.frame.id).sent, actions);
});

winTest('같은 프로세스라도 다른 창을 가리키는 두 번째 클릭은 묶지 않는다', async (t) => {
  t.mock.method(windows, 'WindowFromPhysicalPoint', ({ x }) => (x === -30 ? 9 : 1));
  t.mock.method(windows, 'GetAncestor', (child) => (child === 9 ? 9 : 2));
  const { offer, clicks } = await prepareBatch(t, [action, secondClick]);
  assert.ok(offer.reason);
  assert.equal(clicks.busy(), false);
  assert.equal(send.mock.callCount(), 0);
});

winTest('마지막 좌표가 화면 밖이면 첫 클릭도 준비하지 않는다', async (t) => {
  const { offer, clicks } = await prepareBatch(t, [action, secondClick, { ...thirdClick, x: 120 }]);
  assert.ok(offer.reason);
  assert.equal(clicks.busy(), false);
  assert.equal(send.mock.callCount(), 0);
});

winTest('일반 자동 탐색 또는 미리보기 IPC로 음성 위임의 묶음을 실행할 수 없다', async (t) => {
  const { panel, clicks, offer, runBatch, run, startEffect } = await prepareBatch(t, [
    action,
    secondClick,
  ]);
  assert.equal(offer.batch, true);
  panel.isVisible = () => true;
  panel.isFocused = () => true;
  assert.match((await finishBatch(t, runBatch(true))).message, /승인/);
  for (const kind of ['batch', 'pointer']) {
    assert.equal((await finishBatch(t, run(frame, offer.id, kind))).cancelled, true);
  }
  assert.equal(clicks.busy(), true);
  assert.equal(send.mock.callCount() + startEffect.mock.callCount(), 0);
});

for (const stop of ['전경 창 변경', '항상 허용 끄기', 'Esc']) {
  winTest(`첫 클릭 후 ${stop} 시 남은 묶음 입력은 보내지 않는다`, async (t) => {
    setAlwaysAllow(true);
    t.after(() => setAlwaysAllow(false));
    const { offer, runBatch, startEffect } = await prepareBatch(t, [
      action,
      secondClick,
      textAction,
    ]);
    assert.equal(offer.batch, true);
    t.mock.method(windows, 'SendInput', (count, events, size) => {
      const sent = send(count, events, size);
      if (events.some((event) => event.mouse?.flags === 4)) {
        if (stop === '전경 창 변경') t.mock.method(windows, 'GetForegroundWindow', () => 99);
        if (stop === '항상 허용 끄기') setAlwaysAllow(false);
        if (stop === 'Esc') startEffect.mock.calls[0].arguments[3]();
      }
      return sent;
    });
    const reply = await finishBatch(t, runBatch(true));
    assert.deepEqual(
      mouseEvents().map((event) => event?.flags),
      [0xc001, 2, 4],
    );
    assert.equal(reply.frame, undefined);
    if (stop === 'Esc') assert.equal(reply.cancelled, true);
    else assert.deepEqual(reply.sentTypes, [{ type: 'click' }]);
  });
}

winTest('지정한 앱이 자동 클릭 직전에 전경을 잃으면 입력을 중단한다', async (t) => {
  const { clicks, runAuto } = setupTask(t);
  const target = { root: 2, pid: process.pid + 1 };
  const offer = await clicks.prepare(
    3,
    new ArrayBuffer(0),
    [action],
    undefined,
    { goal: '탐색' },
    target,
  );
  const result = runAuto(offer.id);
  t.mock.method(windows, 'GetForegroundWindow', () => 66);
  await advanceInput(t);
  assert.match((await result).message, /맨 앞에/);
  assert.equal(send.mock.callCount(), 0);
});

for (const pointer of [action, doubleClick, scroll]) {
  winTest(
    '숨긴 패널에서 Main만 자동 탐색하고 원래 모니터에서 결과를 확인한다 · ' + pointer.type,
    async (t) => {
      const { clicks, prepare, run, runAuto, recapture, effect } = setupTask(t);
      const { id } = await prepare(pointer);
      assert.equal((await run(frame, id, 'pointer')).cancelled, true);
      const reply = runAuto(id);
      assert.equal(send.mock.callCount(), 0);
      await advanceInput(t);
      const result = await reply;
      assert.equal(send.mock.callCount(), pointer === scroll ? 1 : pointer === doubleClick ? 5 : 3);
      assert.equal(recapture.mock.calls[0].arguments[0], display.id);
      assert.equal(recapture.mock.calls[0].arguments[2], true);
      assert.deepEqual(clicks.takeReview(result.frame.id).sent, [pointer]);
      assert.deepEqual(effect.end.mock.calls[0].arguments, [true, true]);
      assert.equal(effect.releaseEscape.mock.callCount(), 1);
    },
  );
}

winTest('키보드, 드래그, 여러 동작을 자동으로 실행하지 않고 승인된 입력만 보낸다', async (t) => {
  const { clicks, prepare, runAuto, startEffect, controller } = setupTask(t);
  for (const actions of [
    [drag],
    [action, action],
    [doubleClick, textAction],
    [action, textAction],
  ]) {
    const { id } = await prepare(...actions);
    assert.match((await runAuto(id)).message, /승인/);
  }
  const { id } = await prepare(textAction);
  assert.match(
    (await clicks.runTaskInput(id, 'keyboard', 0, controller.signal, true)).message,
    /승인/,
  );
  assert.equal(startEffect.mock.callCount(), 0);
  const reply = clicks.runTaskInput(id, 'keyboard', 0, controller.signal, false);
  await advanceInput(t);
  assert.match((await reply).message, /키보드 입력을 한 번/);
  assert.equal(send.mock.callCount(), 1);
});

for (const [name, actions, kind] of [
  ['드래그', [drag], 'pointer'],
  ['키 입력', [enter], 'keyboard'],
  ['클릭 후 텍스트 입력', [action, textAction], 'keyboard'],
]) {
  winTest('항상 허용 중에도 입력과 재캡처를 검증한다 · ' + name, async (t) => {
    setAlwaysAllow(true);
    t.after(() => setAlwaysAllow(false));
    const { clicks, prepare, controller, recapture, effect } = setupTask(t);
    const offer = await prepare(...actions);
    const result = clicks.runTaskInput(
      offer.id,
      kind,
      offer.defaultWindowIndex,
      controller.signal,
      true,
    );
    if (actions[0] === drag) await advanceDrag(t);
    else await advanceInput(t);
    const reply = await result;
    assert.deepEqual(clicks.takeReview(reply.frame.id).sent, actions);
    assert.equal(recapture.mock.callCount(), 1);
    assert.deepEqual(effect.end.mock.calls[0].arguments, [true, true]);
    assert.equal(effect.releaseEscape.mock.callCount(), 1);
  });
}

winTest('항상 허용을 입력 직전에 끄거나 전경 창이 바뀌면 키를 보내지 않는다', async (t) => {
  t.after(() => setAlwaysAllow(false));
  const { clicks, prepare, controller } = setupTask(t);
  for (const reason of ['끄기', '전경 전환']) {
    setAlwaysAllow(true);
    const offer = await prepare(enter);
    const result = clicks.runTaskInput(offer.id, 'keyboard', 0, controller.signal, true);
    if (reason === '끄기') setAlwaysAllow(false);
    else t.mock.method(windows, 'GetForegroundWindow', () => 9);
    await advanceInput(t);
    assert.match((await result).message, /취소|맨 앞/);
    assert.equal(send.mock.callCount(), 0);
  }
});

winTest('자동 입력 직전에 전역 Esc를 등록할 수 없으면 마우스를 움직이지 않는다', async (t) => {
  const { prepare, runAuto, effect } = setupTask(t);
  effect.escape = false;
  const proposal = await prepare();
  assert.match((await runAuto(proposal.id)).message, /Esc/);
  assert.equal(send.mock.callCount(), 0);
  assert.deepEqual(effect.end.mock.calls[0].arguments, [false]);
});

winTest('화면 분석 중 바뀐 창은 새 좌표가 맞아도 자동 클릭하지 않는다', async (t) => {
  const { prepare, runAuto } = setupTask(t);
  await Promise.resolve();
  t.mock.method(windows, 'GetWindowTextW', (_, data) => data.write('다른 창', 'utf16le') / 2);
  const { id } = await prepare();
  const reply = runAuto(id);
  await advanceInput(t);
  assert.match((await reply).message, /캡처 시점/);
  assert.equal(send.mock.callCount(), 0);
});

function desktopFixture(t, worker = false) {
  const root = worker ? 11 : 10;
  const icons = 13;
  t.mock.method(windows, 'GetShellWindow', () => 10);
  t.mock.method(windows, 'FindWindowExW', (parent, after, name) => {
    if (worker && !parent && !after && name === 'WorkerW') return root;
    if (parent === root && name === 'SHELLDLL_DefView') return 12;
    if (parent === 12 && name === 'SysListView32') return icons;
    return 0;
  });
  t.mock.method(windows, 'IsWindowVisible', (hwnd) => hwnd === icons);
  t.mock.method(windows, 'GetAncestor', (hwnd) => (hwnd === icons || hwnd === 14 ? root : hwnd));
  t.mock.method(windows, 'GetForegroundWindow', () => root);
  if (worker)
    t.mock.method(windows, 'GetWindowTextW', (hwnd, data) =>
      hwnd === root ? 0 : data.write('테스트 창', 'utf16le') / 2,
    );
  return t.mock.method(windows, 'WindowFromPhysicalPoint', () => icons);
}

for (const worker of [false, true]) {
  winTest(
    '다른 창의 사각형과 겹쳐도 실제 대상이 바탕화면이면 더블 클릭한다 · ' +
      (worker ? 'WorkerW' : '셸'),
    async (t) => {
      desktopFixture(t, worker);
      // 창 2의 사각형은 화면 전체지만 이 좌표에서 입력을 받는 건 아이콘 목록이다.
      const { prepare, runAuto, recapture } = setupTask(t);
      const offer = await prepare(doubleClick);
      const reply = await finishBatch(t, runAuto(offer.id));
      assert.match(reply.message, /더블 클릭/);
      assert.deepEqual(
        mouseEvents().map((event) => event.flags),
        [0xc001, 2, 4, 2, 4],
      );
      assert.equal(recapture.mock.callCount(), 1);
    },
  );
}

winTest('바탕화면 아이콘 목록을 키보드 대상으로 추가하지 않는다', async (t) => {
  desktopFixture(t);
  const { prepare } = setupTask(t);
  assert.deepEqual((await prepare(enter)).windows, ['테스트 창']);
});

winTest('일반 창 목록을 가져오지 못해도 따로 확인한 바탕화면을 클릭한다', async (t) => {
  desktopFixture(t);
  sources.mock.mockImplementationOnce(async () => {
    throw new Error('창 조회 실패');
  });
  const { prepare, runAuto } = setupTask(t);
  const reply = await finishBatch(t, runAuto((await prepare()).id));
  assert.match(reply.message, /왼쪽 클릭/);
  assert.equal(send.mock.callCount(), 3);
});

winTest('실행 대기 중 다른 창이 바탕화면을 실제로 가리면 이동 전에 멈춘다', async (t) => {
  const hit = desktopFixture(t);
  const { prepare, runAuto, recapture } = setupTask(t);
  const result = runAuto((await prepare(doubleClick)).id);
  hit.mock.mockImplementation(() => 2);
  assert.match((await finishBatch(t, result)).message, /가려졌/);
  assert.equal(send.mock.callCount(), 0);
  assert.equal(recapture.mock.callCount(), 0);
});

for (const press of [1, 2]) {
  winTest(
    `바탕화면 더블 클릭 중 ${press}번째 누르기 직전에 다른 창이 나타나면 멈춘다`,
    async (t) => {
      const hit = desktopFixture(t);
      const { prepare, runAuto } = setupTask(t);
      const result = runAuto((await prepare(doubleClick)).id);
      await advance(t, 800);
      if (press === 2) await advance(t, 80, 48);
      hit.mock.mockImplementation(() => 2);
      assert.match((await finishBatch(t, result)).message, /완료하지 못했어요/);
      assert.deepEqual(
        mouseEvents().map((event) => event.flags),
        press === 1 ? [0xc001] : [0xc001, 2, 4],
      );
    },
  );
}

winTest('캡처 뒤 다른 자식 창이 바탕화면 아이콘 자리를 차지하면 누르지 않는다', async (t) => {
  const hit = desktopFixture(t);
  sources.mock.mockImplementationOnce(async () => []);
  const { prepare, runAuto } = setupTask(t);
  hit.mock.mockImplementation(() => 14);
  const offer = await prepare();
  assert.match((await finishBatch(t, runAuto(offer.id))).message, /아이콘 영역/);
  assert.equal(send.mock.callCount(), 0);
});

winTest('셸과 다른 프로세스의 아이콘 목록을 바탕화면으로 인정하지 않는다', async (t) => {
  desktopFixture(t, true);
  t.mock.method(
    windows,
    'GetWindowThreadProcessId',
    (hwnd, pid) => (pid[0] = process.pid + (hwnd === 10 ? 1 : 2)),
  );
  const { prepare } = setupTask(t);
  assert.match((await prepare()).reason, /외부 창/);
  assert.equal(send.mock.callCount(), 0);
});

for (const stop of ['위임 취소', 'Esc', '패널 숨김']) {
  winTest('자동 입력 대기 중 ' + stop + ' 시 입력과 재캡처를 모두 중단한다', async (t) => {
    const { panel, prepare, runAuto, controller, startEffect, recapture } = setupTask(t);
    const reply = runAuto((await prepare()).id);
    if (stop === '위임 취소') controller.abort();
    if (stop === 'Esc') startEffect.mock.calls[0].arguments[3]();
    if (stop === '패널 숨김') panel.emit('hide');
    await advanceInput(t);
    assert.ok((await reply).cancelled);
    assert.equal(send.mock.callCount(), 0);
    assert.equal(recapture.mock.callCount(), 0);
  });
}

winTest('재캡처 도중 Esc를 누르면 다음 화면을 사용하지 않고 전역 Esc를 해제한다', async (t) => {
  const { prepare, runAuto, startEffect, recapture, effect, clicks } = setupTask(t);
  const wait = Promise.withResolvers();
  recapture.mock.mockImplementationOnce(() => wait.promise);
  const reply = runAuto((await prepare()).id);
  await advanceInput(t);
  assert.equal(recapture.mock.callCount(), 1);
  assert.equal(effect.releaseEscape.mock.callCount(), 0);
  startEffect.mock.calls[0].arguments[3]();
  wait.resolve({ display, frame: { id: 4 } });
  assert.ok((await reply).cancelled);
  assert.equal(clicks.takeReview(4), undefined);
  assert.equal(effect.releaseEscape.mock.callCount(), 1);
});

winTest('음성 위임의 제안은 개발용 수동 실행으로 소비되지 않는다', async (t) => {
  const { clicks, prepare, run, startEffect } = setup(t, undefined, () => false);
  const offer = await prepare();
  assert.equal(clicks.busy(), true);
  assert.equal((await run(frame, offer.id, 'pointer')).cancelled, true);
  assert.equal(startEffect.mock.callCount(), 0);
  const pending = clicks.runInput(frame, offer.id, 'pointer');
  assert.equal(startEffect.mock.callCount(), 1);
  clicks.cancel();
  assert.equal((await pending).cancelled, true);
  assert.equal(clicks.busy(), false);
  assert.equal(send.mock.callCount(), 0);
});

winTest('실행 대기 중 전역 Esc로 취소하면 입력과 재캡처 없이 효과만 닫는다', async (t) => {
  const { prepare, execute, startEffect, effect, recapture } = setup(t);
  const offer = await prepare();
  assert.equal(startEffect.mock.callCount(), 0);
  const result = execute(frame, offer.id);
  const [id, pointer, keyboard, stop] = startEffect.mock.calls[0].arguments;
  assert.equal(id, display.id);
  assert.deepEqual(pointer, { type: 'click', path: [{ x: -60, y: 45 }] });
  assert.equal(keyboard, false);
  stop();
  await advanceInput(t);
  assert.match(await result, /취소/);
  assert.equal(effect.end.mock.callCount(), 1);
  assert.deepEqual(effect.end.mock.calls[0].arguments, [false]);
  assert.equal(send.mock.callCount(), 0);
  assert.equal(recapture.mock.callCount(), 0);
});

winTest('키보드 효과는 좌표 없이 표시하고 Esc 전송 전에 중지 단축키를 해제한다', async (t) => {
  const { prepare, execute, startEffect, effect } = setup(t);
  const offer = await prepare({ type: 'keypress', keys: ['ESC'] });
  const result = execute(frame, offer.id, 'keyboard', 0);
  assert.deepEqual(startEffect.mock.calls[0].arguments.slice(0, 3), [display.id, undefined, true]);
  await advanceInput(t);
  assert.match(await result, /보냈어요/);
  assert.equal(effect.releaseEscape.mock.callCount(), 1);
  assert.equal(effect.releaseEscape.mock.calls[0].result, 0);
  assert.equal(send.mock.callCount(), 1);
});

for (const change of ['커서 이동', '커서 조회 실패', '다른 창', '취소']) {
  winTest('커서를 옮긴 뒤 기다리는 동안 ' + change + ' 시 버튼을 누르지 않는다', async (t) => {
    const { prepare, execute, clicks, recapture } = setup(t);
    const result = execute(frame, (await prepare()).id);
    await advance(t, 800);
    if (change === '커서 이동') t.mock.method(windows, 'GetPhysicalCursorPos', () => 1);
    if (change === '커서 조회 실패') t.mock.method(windows, 'GetPhysicalCursorPos', () => 0);
    if (change === '다른 창') t.mock.method(windows, 'GetAncestor', () => 7);
    if (change === '취소') clicks.cancel();
    await advance(t, 80);
    assert.match(await result, /취소|완료하지 못했어요/);
    assert.deepEqual(
      mouseEvents().map((event) => event.flags),
      [0xc001],
    );
    assert.equal(recapture.mock.callCount(), 0);
  });
}

winTest('비활성 창에도 첫 클릭을 보내되 커서를 옮기면 두 번째 클릭을 보내지 않는다', async (t) => {
  const { prepare, execute } = setup(t);
  let active = false;
  t.mock.method(windows, 'GetForegroundWindow', () => (active ? 2 : 777));
  const result = execute(frame, (await prepare(doubleClick)).id);
  await advance(t, 800, 80, 48);
  active = true;
  t.mock.method(windows, 'GetPhysicalCursorPos', () => 1);
  await advance(t, 48);
  assert.match(await result, /완료하지 못했어요/);
  assert.deepEqual(
    mouseEvents().map((event) => event.flags),
    [0xc001, 2, 4],
  );
});

winTest('더블 클릭은 한 좌표에서 두 번 누르고 떼며 키보드 동작은 묶지 않는다', async (t) => {
  const { prepare, execute, recapture } = setup(t);
  const offer = await prepare(doubleClick, textAction);
  assert.equal(offer.keyboard, undefined);
  assert.match(await execute(frame, offer.id, 'keyboard'), /취소/);
  const result = execute(frame, offer.id);
  await advance(t, 800, 80, 48);
  assert.deepEqual(
    mouseEvents().map((event) => event.flags),
    [0xc001, 2, 4],
  );
  await advance(t, 48, 48);
  assert.match(await result, /더블 클릭/);
  assert.deepEqual(
    mouseEvents().map((m) => m.flags),
    [0xc001, 2, 4, 2, 4],
  );
  assert.equal(recapture.mock.callCount(), 1);
});

for (const press of [1, 2]) {
  winTest('더블 클릭 ' + press + '번째 누름 도중 취소하면 버튼을 해제한다', async (t) => {
    const { prepare, execute } = setup(t);
    const result = execute(frame, (await prepare(doubleClick)).id);
    await advance(t, 800, 80);
    if (press === 2) await advance(t, 48, 48);
    assert.equal(mouseEvents().at(-1).flags, 2);
    t.mock.method(windows, 'GetAsyncKeyState', (key) => (key === 27 ? -1 : 0));
    await advance(t, 48);
    assert.match(await result, /완료하지 못했어요/);
    assert.equal(send.mock.callCount(), press * 2 + 1);
    assert.equal(mouseEvents().at(-1).flags, 4);
  });
}

for (const sign of [1, -1]) {
  winTest(
    '스크롤은 별도 클릭 없이 창을 활성화하고 세로·가로 휠 방향을 변환한다 ' + sign,
    async (t) => {
      const { prepare, execute, recapture } = setup(t);
      const proposal = {
        ...scroll,
        scroll_x: scroll.scroll_x * sign,
        scroll_y: scroll.scroll_y * sign,
      };
      const offer = await prepare(proposal, enter);
      assert.equal(offer.keyboard, undefined);
      const result = execute(frame, offer.id);
      await advanceInput(t);
      assert.match(await result, /스크롤/);
      assert.equal(windows.SetForegroundWindow.mock.callCount(), 1);
      assert.deepEqual(
        mouseEvents().map((m) => [m.flags, m.data | 0]),
        [
          [0xc001, 0],
          [0x0800, -360 * sign],
          [0x1000, 240 * sign],
        ],
      );
      assert.equal(recapture.mock.callCount(), 1);
    },
  );
}

winTest('스크롤 직전 포커스를 빼앗기면 휠을 보내지 않는다', async (t) => {
  const { prepare, execute, recapture } = setup(t);
  const offer = await prepare(scroll);
  const result = execute(frame, offer.id);
  t.mock.timers.tick(800);
  await Promise.resolve();
  t.mock.method(windows, 'GetForegroundWindow', () => 999);
  t.mock.timers.tick(60);
  assert.match(await result, /스크롤 대상/);
  assert.equal(send.mock.callCount(), 0);
  assert.equal(recapture.mock.callCount(), 0);
});

winTest('스크롤할 창을 활성화하는 동안 모니터 배율이 바뀌면 중단한다', async (t) => {
  const { prepare, execute } = setup(t);
  const result = execute(frame, (await prepare(scroll)).id);
  t.mock.timers.tick(800);
  await Promise.resolve();
  display.scaleFactor = 1.25;
  try {
    t.mock.timers.tick(60);
    assert.match(await result, /모니터/);
    assert.equal(send.mock.callCount(), 0);
  } finally {
    display.scaleFactor = 1.5;
  }
});

function advanceDrag(t) {
  return advance(t, 800, 80, 56, 16, 16, 72, 80);
}

winTest('드래그는 음수 모니터에서 시작점부터 중간점과 끝점까지 이동한 후 해제한다', async (t) => {
  const { panel, prepare, execute, recapture, effect } = setup(t);
  const offer = await prepare(drag, textAction);
  assert.ok(offer.id);
  assert.equal(offer.keyboard, undefined);
  const result = execute(frame, offer.id);
  await advance(t, 800, 80, 55);
  assert.equal(effect.move.mock.callCount(), 0);
  await advance(t, 1, 16, 16, 71);
  assert.equal(effect.move.mock.callCount(), 3);
  assert.equal(mouseEvents().at(-1).flags, 0xc001);
  await advance(t, 1, 80);
  assert.match(await result, /드래그/);
  assert.deepEqual(
    effect.move.mock.calls.map((call) => call.arguments[0]),
    [-73, -47, -20].map((x) => ({ x, y: 45 })),
  );
  assert.equal(effect.end.mock.callCount(), 1);
  assert.deepEqual(effect.end.mock.calls[0].arguments, [true]);
  assert.equal(effect.end.mock.calls[0].result, 0);
  assert.deepEqual(
    mouseEvents().map((m) => m.flags),
    [0xc001, 2, 0xc001, 0xc001, 0xc001, 4],
  );
  assert.deepEqual(
    mouseEvents()
      .filter((m) => m.flags === 0xc001)
      .map((m) => m.dx),
    [-100, -73, -47, -20].map((x) => absoluteAxis(x, -120, 360)),
  );
  assert.deepEqual(
    panel.setIgnoreMouseEvents.mock.calls.map((c) => c.arguments[0]),
    [true, false, true, false],
  );
  assert.equal(recapture.mock.callCount(), 1);
});

winTest('드롭 직전에 취소해도 버튼을 놓고 화면을 새로 보내지 않는다', async (t) => {
  const { prepare, execute, clicks, recapture } = setup(t);
  const result = execute(frame, (await prepare(drag)).id);
  await advance(t, 800, 80, 56, 16, 16);
  clicks.cancel();
  assert.match(await result, /취소/);
  assert.deepEqual(
    mouseEvents().map((event) => event.flags),
    [0xc001, 2, 0xc001, 0xc001, 0xc001, 4],
  );
  assert.equal(recapture.mock.callCount(), 0);
});

// 드래그 입력 자체는 항상 오른쪽 80px이다. 결과에는 실제 창 변위만 사용한다.
for (const [name, rect, delta, expected] of [
  ['오른쪽 이동', [-90, 0, 30, 90], { dx: 30, dy: 0 }, /오른쪽 30px/],
  ['대각선 이동', [-132, -5, -12, 85], { dx: -12, dy: -5 }, /왼쪽 12px, 위 5px/],
  ['위치 유지', [-120, 0, 0, 90], { dx: 0, dy: 0 }, /위치와 크기는 그대로/],
  ['크기 변경', [-90, 0, 0, 90], undefined, /크기가 바뀌/],
  ['PID 변경', [-90, 0, 30, 90], undefined, /다시 확인하지 못/],
  ['창 교체', [-90, 0, 30, 90], undefined, /다시 확인하지 못/],
]) {
  winTest('드래그 후 재캡처한 창의 이동량 검증 · ' + name, async (t) => {
    const { clicks, prepare, recapture, controller } = setupTask(t);
    recapture.mock.mockImplementationOnce(async () => {
      t.mock.method(windows, 'GetWindowRect', (_, out) => {
        out.set(rect);
        return 1;
      });
      if (name === 'PID 변경')
        t.mock.method(windows, 'GetWindowThreadProcessId', (_, pid) => (pid[0] = process.pid + 2));
      if (name === '창 교체') t.mock.method(windows, 'GetAncestor', () => 3);
      return { display, frame: { id: 4 } };
    });
    const { id } = await prepare(drag);
    const result = clicks.runTaskInput(id, 'pointer', undefined, controller.signal, false);
    await advanceDrag(t);
    const reply = await result;
    assert.equal(reply.message, '드래그를 한 번 보냈어요.');
    const review = clicks.takeReview(reply.frame.id);
    assert.deepEqual(review.windowDelta, delta);
    assert.match(review.message, expected);
    assert.doesNotMatch(review.message, /테스트 창|-120|80px/);
    assert.equal(recapture.mock.callCount(), 1);
  });
}

for (const mode of ['중지', 'Esc', '포커스 상실', '전송 실패']) {
  winTest('드래그 도중 ' + mode + ' 시 버튼을 해제하고 패널을 복원한다', async (t) => {
    const { panel, clicks, prepare, execute, effect, recapture } = setup(t);
    const result = execute(frame, (await prepare(drag)).id);
    await advance(t, 800, 80);
    assert.equal(mouseEvents().at(-1).flags, 2);
    if (mode === '중지') clicks.cancel();
    if (mode === 'Esc') t.mock.method(windows, 'GetAsyncKeyState', (key) => (key === 27 ? -1 : 0));
    if (mode === '포커스 상실') t.mock.method(windows, 'GetForegroundWindow', () => 999);
    if (mode === '전송 실패') send.mock.mockImplementationOnce(() => 0);
    t.mock.timers.tick(56);
    assert.match(await result, /취소|완료하지 못했어요/);
    assert.equal(effect.move.mock.callCount(), 0);
    assert.equal(effect.end.mock.callCount(), 1);
    assert.deepEqual(effect.end.mock.calls[0].arguments, [false]);
    assert.equal(recapture.mock.callCount(), 0);
    assert.equal(mouseEvents().at(-1).flags, 4);
    assert.equal(panel.setIgnoreMouseEvents.mock.calls.at(-1).arguments[0], false);
  });
}

winTest('드래그 중단 때 버튼 해제에 실패하면 해제만 한 번 더 시도한다', async (t) => {
  const { clicks, prepare, execute } = setup(t);
  const result = execute(frame, (await prepare(drag)).id);
  await advance(t, 800, 80);
  send.mock.mockImplementationOnce(() => 0);
  clicks.cancel();
  await result;
  assert.deepEqual(
    mouseEvents().map((m) => m.flags),
    [0xc001, 2, 4, 4],
  );
});

winTest('드래그 경로 중간에 다른 창이 있으면 제안과 실행을 모두 차단한다', async (t) => {
  const { prepare, execute } = setup(t);
  const offer = await prepare(drag);
  t.mock.method(windows, 'WindowFromPhysicalPoint', (p) => (p.x === -73 ? 9 : 1));
  t.mock.method(windows, 'GetAncestor', (child) => (child === 9 ? 10 : 2));
  const result = execute(frame, offer.id);
  t.mock.timers.tick(800);
  assert.match(await result, /대상 창/);
  assert.match((await prepare(drag)).reason, /한 창/);
  assert.equal(send.mock.callCount(), 0);
});

winTest('잘못된 경로·거리·보조 키로 실행 제안을 만들지 않는다', async (t) => {
  const { prepare } = setup(t);
  for (const invalid of [
    { ...drag, path: [drag.path[0], drag.path[0]] },
    { ...drag, path: [drag.path[0], { x: 120, y: 45 }, drag.path[1]] },
    { ...scroll, scroll_x: 0, scroll_y: 0 },
    { ...scroll, scroll_x: 10001 },
    { ...scroll, scroll_y: 0.2 },
    { ...doubleClick, x: -1 },
    ...[drag, scroll, doubleClick].map((a) => ({ ...a, keys: ['Ctrl'] })),
  ])
    assert.ok((await prepare(invalid)).reason);
  assert.equal(send.mock.callCount(), 0);
});

for (const [title, actions, kind] of [
  ['클릭', [action], 'pointer'],
  ['클릭과 한글 입력', [action, textAction, enter], 'keyboard'],
  ['키보드 단독', [textAction], 'keyboard'],
]) {
  winTest(
    title + ' 후 원래 모니터만 한 번 캡처하고 새 화면 번호로 다음 제안을 받는다',
    async (t) => {
      const { clicks, prepare, run, recapture } = setup(t);
      const offer = await prepare(...actions);
      const result = run(frame, offer.id, kind, 0);
      assert.equal(recapture.mock.callCount(), 0);
      await advanceInput(t);
      const reply = await result;
      assert.equal(reply.frame.id, 4);
      assert.equal(recapture.mock.callCount(), 1);
      assert.equal(recapture.mock.calls[0].arguments[0], display.id);
      assert.equal(
        send.mock.callCount(),
        (actions[0] === action ? 3 : 0) + (kind === 'keyboard' ? 1 : 0),
      );
      assert.ok((await prepare()).reason);
      const next = await clicks.prepare(reply.frame.id, new ArrayBuffer(0), [action]);
      assert.equal(next.title, '테스트 창');
      assert.notEqual(next.id, offer.id);
    },
  );
}

for (const [title, actions, kind, sent] of [
  ['클릭만 선택', [action, textAction, enter], 'pointer', [action]],
  ['클릭 후 입력', [action, textAction, enter], 'keyboard', [action, textAction]],
  ['키보드 단독', [textAction, enter], 'keyboard', [textAction]],
]) {
  winTest(title + ' 시 새 화면에서 실제로 보낸 동작만 한 번 확인할 수 있다', async (t) => {
    const context = {
      goal: '소울 검색',
      call: { type: 'computer_call', call_id: 'call_test', actions },
    };
    const { clicks, prepare, run } = setup(t, context);
    const offer = await prepare(...actions);
    assert.equal(clicks.takeReview(3), undefined);
    const result = run(frame, offer.id, kind, 0);
    await advanceInput(t);
    const reply = await result;
    assert.equal(clicks.takeReview(3), undefined);
    assert.deepEqual(clicks.takeReview(reply.frame.id), {
      ...context,
      sent,
      message: reply.message,
    });
    assert.equal(clicks.takeReview(reply.frame.id), undefined);
  });
}

for (const reason of ['취소', '수동 캡처', '새 제안', '만료']) {
  winTest(reason + ' 후 이전 입력으로 결과를 판단할 수 없다', async (t) => {
    const { clicks, prepare, run } = setup(t, { goal: '클릭' });
    const result = run(frame, (await prepare()).id, 'pointer');
    await advanceInput(t);
    const { id } = (await result).frame;
    if (reason === '취소') clicks.cancel();
    if (reason === '수동 캡처') clicks.captured(5, display);
    if (reason === '새 제안') await clicks.prepare(id, new ArrayBuffer(0), [action]);
    if (reason === '만료') t.mock.timers.tick(90_000);
    assert.equal(clicks.takeReview(id), undefined);
  });
}

winTest('재캡처 실패 시 입력 성공을 보존하고 이전 제안을 다시 실행하지 않는다', async (t) => {
  const { clicks, prepare, run, recapture } = setup(t, { goal: '클릭' });
  recapture.mock.mockImplementationOnce(async () => {
    throw new Error('capture failed');
  });
  const offer = await prepare();
  const result = run(frame, offer.id, 'pointer');
  await advanceInput(t);
  const reply = await result;
  assert.equal(reply.frame, null);
  assert.match(reply.message, /보냈어요/);
  assert.equal(clicks.takeReview(3), undefined);
  assert.equal(clicks.takeReview(4), undefined);
  await run(frame, offer.id, 'pointer');
  assert.equal(send.mock.callCount(), 3);
  assert.equal(recapture.mock.callCount(), 1);
});

winTest('재캡처 중 수동 캡처가 시작되면 늦은 자동 화면을 버린다', async (t) => {
  const { prepare, clicks, run, recapture } = setup(t);
  const wait = Promise.withResolvers();
  recapture.mock.mockImplementationOnce(() => wait.promise);
  const result = run(frame, (await prepare()).id, 'pointer');
  await advanceInput(t);
  clicks.captured(5, display);
  assert.ok(recapture.mock.calls[0].arguments[1].aborted);
  wait.resolve({ display, frame: { id: 4 } });
  const reply = await result;
  assert.equal(reply.frame, null);
  assert.match(reply.message, /클릭을 한 번 보냈어요/);
  assert.ok((await clicks.prepare(5, new ArrayBuffer(0), [action])).id);
});

// 클릭 좌표 (-60, 45)px는 150% 배율에서 패널 내부 (250, 360)에 해당한다.
function coverPoint(t, panel) {
  panel.getBounds = () => ({ x: -290, y: -330, width: 510, height: 734 });
  function covered(x = 250, y = 360) {
    const rects = panel.setShape.mock.calls.at(-1)?.arguments[0];
    return (
      !rects?.length ||
      rects.some((r) => x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height)
    );
  }
  t.mock.method(
    windows,
    'GetWindowThreadProcessId',
    (_, pid) => (pid[0] = covered() ? process.pid : process.pid + 1),
  );
  return covered;
}

winTest('패널 뒤의 창을 찾아 클릭과 텍스트 입력을 실행하고 패널을 복원한다', async (t) => {
  const { panel, prepare, execute } = setup(t);
  const covered = coverPoint(t, panel);
  const offer = await prepare(action, textAction, enter);
  assert.equal(offer.title, '테스트 창');
  assert.equal(offer.keyboard, '텍스트 입력');
  assert.ok(covered());
  const result = execute(frame, offer.id, 'keyboard');
  t.mock.timers.tick(800);
  await Promise.resolve();
  assert.ok(!covered());
  assert.ok(covered(50, 50));
  assert.equal(send.mock.callCount(), 1);
  await advance(t, 80, 56, 150);
  assert.match(await result, /한 번씩/);
  assert.equal(send.mock.callCount(), 4);
  assert.ok(covered());
});

winTest('제안 이후 패널을 옮겨 좌표를 가려도 클릭이 전달될 때까지 그 부분만 비운다', async (t) => {
  const { panel, prepare, execute } = setup(t);
  const { id } = await prepare();
  assert.equal(panel.setShape.mock.callCount(), 0);
  const covered = coverPoint(t, panel);
  const result = execute(frame, id);
  t.mock.timers.tick(800);
  await Promise.resolve();
  assert.equal(send.mock.callCount(), 1);
  assert.ok(!covered());
  await advance(t, 80, 56, 80);
  assert.match(await result, /보냈어요/);
  assert.ok(covered());
});

winTest('패널 뒤의 창이 바뀌면 입력을 차단하고 패널을 복원한다', async (t) => {
  const { panel, prepare, execute } = setup(t);
  const covered = coverPoint(t, panel);
  const offer = await prepare(action, textAction);
  const result = execute(frame, offer.id, 'keyboard');
  t.mock.method(windows, 'GetAncestor', () => 42);
  t.mock.timers.tick(800);
  assert.match(await result, /대상 창/);
  assert.ok(covered());
  assert.equal(send.mock.callCount(), 0);
});

winTest('클릭 후 텍스트 입력을 명시적으로 선택하면 다음 Enter까지 보내지 않는다', async (t) => {
  const { prepare, execute } = setup(t);
  const offer = await prepare(action, textAction, enter);
  assert.equal(offer.keyboard, '텍스트 입력');
  const result = execute(frame, offer.id, 'keyboard');
  await advanceInput(t);
  assert.match(await result, /한 번씩/);
  assert.equal(send.mock.callCount(), 4);
  const keys = send.mock.calls.at(-1).arguments[1];
  assert.deepEqual(
    keys.map(({ key }) => key.scan),
    [0xc18c, 0xc18c, 0xc6b8, 0xc6b8],
  );
  await execute(frame, offer.id, 'keyboard');
  assert.equal(send.mock.callCount(), 4);
});

winTest(
  '클릭만 선택하거나 중간 동작이 지원되지 않으면 뒤의 키 입력을 실행하지 않는다',
  async (t) => {
    const { prepare, execute } = setup(t);
    const blocked = await prepare(action, { type: 'wait' }, textAction);
    assert.equal(blocked.keyboard, undefined);
    assert.match(await execute(frame, blocked.id, 'keyboard'), /취소/);
    const { id } = await prepare(action, textAction);
    const result = execute(frame, id, 'pointer');
    await advanceInput(t);
    assert.match(await result, /클릭/);
    assert.equal(send.mock.callCount(), 3);
  },
);

for (const [name, active, titles, goal, expected] of [
  ['활성 창이 두 번째면 그 창을 선택한다', 3, ['메모장', '카카오톡'], '찾기', 1],
  ['명시된 창이 하나면 활성 창보다 우선한다', 2, ['브라우저', '편집기'], '편집기에서 찾기', 1],
  ['활성 창이 없어도 후보가 하나면 선택한다', 99, ['메모장'], '찾기', 0],
  [
    '활성 창이 없으면 요청에 명시한 제목을 선택한다',
    99,
    ['메모장', '카카오톡'],
    '카카오톡에서 찾기',
    1,
  ],
  ['제목 일부만 일치하면 직접 고른다', 99, ['메모장', '카카오'], '카카오톡에서 찾기', undefined],
  ['같은 제목이 여럿이면 직접 고른다', 99, ['메모장', '메모장'], '메모장에서 찾기', undefined],
  ['활성 창과 요청 단서가 없으면 직접 고른다', 99, ['메모장', '카카오톡'], '찾기', undefined],
]) {
  winTest('키보드 기본 대상 · ' + name, async (t) => {
    const { prepare } = setup(t, { goal });
    sources.mock.mockImplementationOnce(async () =>
      titles.map((_, i) => ({ id: `window:${i + 2}:0` })),
    );
    t.mock.method(windows, 'GetAncestor', (handle) => handle);
    t.mock.method(windows, 'GetForegroundWindow', () => active);
    t.mock.method(
      windows,
      'GetWindowTextW',
      (handle, data) => data.write(titles[handle - 2], 'utf16le') / 2,
    );
    const offer = await prepare(textAction);
    assert.deepEqual(offer.windows, titles);
    assert.equal(offer.defaultWindowIndex, expected);
    assert.equal(windows.SetForegroundWindow.mock.callCount(), 0);
    assert.equal(send.mock.callCount(), 0);
  });
}

winTest('키보드 단독 제안은 선택한 창의 번호만 받아 원래 제안된 키만 보낸다', async (t) => {
  const { prepare, execute } = setup(t);
  const offer = await prepare({ type: 'keypress', keys: ['CTRL', 'F'] }, textAction);
  assert.deepEqual(offer.windows, ['테스트 창']);
  for (const index of [undefined, -1, 1, '0', { text: '임의 입력' }]) {
    assert.match(await execute(frame, offer.id, 'keyboard', index), /취소/);
  }
  assert.equal(windows.SetForegroundWindow.mock.callCount(), 0);
  const result = execute(frame, offer.id, 'keyboard', 0);
  await advanceInput(t);
  assert.match(await result, /보냈어요/);
  assert.deepEqual(windows.SetForegroundWindow.mock.calls[0].arguments, [2]);
  assert.equal(send.mock.callCount(), 1);
  assert.deepEqual(
    send.mock.calls[0].arguments[1].map(({ key }) => key.vk),
    [17, 70, 70, 17],
  );
});

winTest('키보드 대상은 현재 모니터에 있는 외부 창으로 제한한다', async (t) => {
  const { prepare } = setup(t);
  t.mock.method(windows, 'GetWindowRect', (_, out) => {
    out.set([0, 0, 120, 90]);
    return 1;
  });
  assert.ok((await prepare(textAction)).reason);
  assert.ok((await prepare({ type: 'keypress', keys: ['CTRL', 'V'] })).reason);
});

for (const [name, method, replacement] of [
  ['창 활성화 실패', 'SetForegroundWindow', () => 0],
  ['다른 창으로 포커스 이동', 'GetForegroundWindow', () => 999],
  ['포커스 조회 실패', 'GetGUIThreadInfo', () => 0],
  ['대상 제목 변경', 'GetWindowTextW', (_, data) => data.write('다른 창', 'utf16le') / 2],
]) {
  winTest(name + ' 시 키 입력을 보내지 않는다', async (t) => {
    const { prepare, execute } = setup(t);
    const { id } = await prepare(textAction);
    t.mock.method(windows, method, replacement);
    const result = execute(frame, id, 'keyboard', 0);
    await advanceInput(t);
    assert.match(await result, /중단/);
    assert.equal(send.mock.callCount(), 0);
  });
}

winTest('클릭 직후 대상이 바뀌면 텍스트를 보내지 않는다', async (t) => {
  const { clicks, prepare, execute, recapture } = setup(t, { goal: '소울 입력' });
  const { id } = await prepare(action, textAction);
  t.mock.method(windows, 'GetForegroundWindow', () => 999);
  const result = execute(frame, id, 'keyboard');
  await advanceInput(t);
  const message = await result;
  assert.match(message, /포커스/);
  assert.deepEqual(clicks.takeReview(4), { goal: '소울 입력', sent: [action], message });
  assert.equal(send.mock.callCount(), 3);
  assert.equal(recapture.mock.callCount(), 1);
});

winTest('확인 창 없이 첫 클릭만 한 번 전송하고 제안 번호와 캡처를 재사용하지 않는다', async (t) => {
  const { prepare, execute } = setup(t);
  const { id, title } = await prepare();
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
  await advance(t, 1, 79);
  assert.deepEqual(
    mouseEvents().map((event) => event.flags),
    [0xc001],
  );
  await advance(t, 1, 55);
  assert.deepEqual(
    mouseEvents().map((event) => event.flags),
    [0xc001, 2],
  );
  await advance(t, 1);
  assert.match(await result, /보냈어요/);
  const events = mouseEvents();
  assert.deepEqual(
    events.map((event) => event.flags),
    [0xc001, 2, 4],
  );
  assert.equal(events[0].dx, absoluteAxis(-60, -120, 360));
  assert.equal(events[0].dy, absoluteAxis(45, 0, 90));
  await execute(frame, id);
  assert.equal(send.mock.callCount(), 3);
  assert.ok((await prepare()).reason);
});

winTest(
  '먼저 실행해야 하는 동작을 건너뛰지 않으며 개별 창, 자기 창, 만료된 캡처는 차단한다',
  async (t) => {
    const { prepare, clicks } = setup(t);
    for (const first of [
      { type: 'move' },
      { ...action, keys: ['Ctrl'] },
      { ...action, button: 'right' },
      { ...action, x: 120 },
    ]) {
      assert.ok((await prepare(first)).reason);
    }
    t.mock.method(windows, 'GetWindowThreadProcessId', (_, pid) => (pid[0] = process.pid));
    assert.ok((await prepare()).reason);
    clicks.captured(3);
    assert.ok((await prepare()).reason);
    clicks.captured(3, display);
    t.mock.timers.tick(90001);
    assert.match((await prepare()).reason, /90초/);
  },
);

winTest('중지, Esc, 포커스 상실, 재캡처는 대기 중인 입력을 취소한다', async (t) => {
  const { prepare, execute, panel, clicks, recapture } = setup(t);
  for (const cancel of [
    clicks.cancel,
    () => panel.webContents.emit('before-input-event', { preventDefault() {} }, { key: 'Escape' }),
    () => panel.emit('blur'),
    () => clicks.captured(4, display),
  ]) {
    const result = execute(frame, (await prepare()).id);
    await Promise.resolve();
    cancel();
    t.mock.timers.tick(800);
    assert.match(await result, /취소/);
  }
  assert.equal(recapture.mock.callCount(), 0);
  assert.equal(send.mock.callCount(), 0);
});

winTest('비트맵과 화면 색상 API 없이도 같은 좌표의 창을 재확인하고 클릭한다', async (t) => {
  const { prepare, execute } = setup(t);
  windows.WindowFromPhysicalPoint.mock.resetCalls();
  const result = execute(frame, (await prepare()).id);
  await advanceInput(t);
  assert.match(await result, /보냈어요/);
  const points = windows.WindowFromPhysicalPoint.mock.calls.map((call) => call.arguments[0]);
  assert.deepEqual(points, [
    { x: -60, y: 45 },
    { x: -60, y: 45 },
    { x: -60, y: 45 },
  ]);
  assert.equal(send.mock.callCount(), 3);
});

winTest('대기 도중 캡처가 만료된 경우에만 90초 경과를 표시한다', async (t) => {
  const { prepare, execute } = setup(t);
  t.mock.timers.tick(89900);
  const result = execute(frame, (await prepare()).id);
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
  ['자식 창 변경', (t) => t.mock.method(windows, 'WindowFromPhysicalPoint', () => 33), /대상 창/],
  ['창 DPI 변경', (t) => t.mock.method(windows, 'GetDpiForWindow', () => 96), /대상 창/],
  [
    '프로세스 변경',
    (t) =>
      t.mock.method(windows, 'GetWindowThreadProcessId', (_, pid) => (pid[0] = process.pid + 2)),
    /대상 창/,
  ],
  [
    '창 이동',
    (t) =>
      t.mock.method(windows, 'GetWindowRect', (_, rect) => {
        rect.set([-119, 0, 1, 90]);
        return 1;
      }),
    /대상 창/,
  ],
  [
    '창 크기 변경',
    (t) =>
      t.mock.method(windows, 'GetWindowRect', (_, rect) => {
        rect.set([-120, 0, 0, 85]);
        return 1;
      }),
    /대상 창/,
  ],
  [
    '보조 키 눌림',
    (t) => t.mock.method(windows, 'GetAsyncKeyState', () => -32768),
    /입력을 완료하지/,
  ],
  ['커서 이동 제한', (t) => t.mock.method(windows, 'GetClipCursor', () => 0), /입력을 완료하지/],
]) {
  winTest('실행 직전 ' + name + ' 시 이유를 표시하고 클릭하지 않는다', async (t) => {
    const { prepare, execute } = setup(t);
    const result = execute(frame, (await prepare()).id);
    await Promise.resolve();
    change(t);
    t.mock.timers.tick(800);
    assert.match(await result, reason);
    assert.equal(send.mock.callCount(), 0);
    display.scaleFactor = 1.5;
  });
}
