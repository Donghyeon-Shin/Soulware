import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mock, test } from 'node:test';
import { captureFrame } from '../app/lib/capture.ts';

// 실제 창 목록이나 화면을 읽지 않고 IPC와 한 프레임 캡처를 확인한다.
const target = { id: 'window:50:0', name: '테스트 창' };
const own = {
  getMediaSourceId: () => 'window:10:1',
  isContentProtected: () => false,
  isDestroyed: () => false,
  setContentProtection: mock.fn(),
};
const displays = [
  { id: 12, bounds: { x: -160, y: 0, width: 160, height: 90 } },
  { id: 37, bounds: { x: -320, y: 0, width: 160, height: 90 } },
];
const screens = [
  { id: 'screen:0:0', display_id: '12' },
  { id: 'screen:1:0', display_id: '37' },
];
const getSources = mock.fn(async ({ types }) =>
  types[0] === 'screen'
    ? screens
    : [
        { id: 'window:10:0', name: '음성 패널' },
        { id: 'window:20:1', name: '아바타' },
        { id: 'screen:0:0', name: '전체 화면' },
        { ...target, thumbnail: '전달하면 안 되는 정보' },
      ],
);
mock.module('electron', {
  namedExports: {
    BrowserWindow: { getAllWindows: () => [own, { ...own, isContentProtected: () => true }] },
    screen: {
      getCursorScreenPoint: () => ({ x: -120, y: 100 }),
      getDisplayNearestPoint: ({ x }) => (x < 0 ? displays[1] : displays[0]),
      getAllDisplays: () => displays,
      dipToScreenRect: (_, rect) => rect,
    },
    desktopCapturer: { getSources },
  },
});
const readScreen = mock.fn(({ width, height }) => new ArrayBuffer(width * height * 4));
mock.module('../src/computerUse/windowsScreen.ts', {
  namedExports: { createScreenReader: () => readScreen },
});
const { setupWindowCapture } = await import('../src/computerUse/capture.ts');

function setupPanel() {
  const panel = new EventEmitter();
  const frame = { url: 'http://localhost/' };
  const handlers = {};
  let request;
  panel.isVisible = () => true;
  panel.webContents = Object.assign(new EventEmitter(), {
    mainFrame: frame,
    isDestroyed: () => false,
    ipc: {
      handle: (name, fn) => {
        handlers[name] = fn;
      },
    },
    session: {
      setDisplayMediaRequestHandler: (fn) => {
        request = fn;
      },
    },
  });
  const captured = mock.fn();
  const { ready, busy, recapture, captureForTask } = setupWindowCapture(
    panel,
    frame.url,
    (event) => event === frame,
    captured,
  );
  const list = handlers['capture:list'];
  const select = handlers['capture:select'];
  const grant = (overrides = {}) => {
    let granted;
    request(
      { frame, userGesture: true, videoRequested: true, audioRequested: false, ...overrides },
      (streams) => {
        granted = streams;
      },
    );
    return granted;
  };
  return {
    panel,
    frame,
    ready,
    busy,
    list,
    select,
    grant,
    captured,
    recapture,
    captureForTask,
    finish: handlers['capture:finish'],
  };
}

test('음성 위임은 패널이 숨겨져 있어도 커서가 있는 모니터 한 대만 읽는다', async () => {
  const { panel, captureForTask, ready, grant, recapture, captured } = setupPanel();
  panel.isVisible = () => false;
  readScreen.mock.resetCalls();
  const { signal } = new AbortController();
  assert.equal(await captureForTask(AbortSignal.abort(), true), undefined);
  assert.equal(await recapture(12, signal), undefined);
  const result = await captureForTask(signal, false);
  assert.equal(result.width, 160);
  assert.equal(captured.mock.callCount(), 0);
  assert.deepEqual(
    readScreen.mock.calls.map((call) => call.arguments[0]),
    [displays[1].bounds],
  );
  assert.equal(ready(), false);
  assert.equal(grant(), null);
  const actionFrame = await captureForTask(signal, true);
  assert.deepEqual(captured.mock.calls[0].arguments, [actionFrame.id, displays[1], true]);
  // 창을 복원하는 사이에 커서가 이동해도 준비한 모니터만 읽고 입력 대상도 함께 등록.
  const pinned = await captureForTask(signal, true, displays[0].id);
  assert.deepEqual(captured.mock.calls[1].arguments, [pinned.id, displays[0], true]);
  assert.deepEqual(readScreen.mock.calls.at(-1).arguments[0], displays[0].bounds);
});

test('음성 작업은 패널이 숨겨져 있어도 원래 모니터만 재캡처하고 미리보기 권한을 열지 않는다', async () => {
  const { panel, recapture, ready, grant } = setupPanel();
  panel.isVisible = () => false;
  readScreen.mock.resetCalls();
  const { signal } = new AbortController();
  assert.equal(await recapture(12, AbortSignal.abort(), true), undefined);
  assert.equal(await recapture(12, signal), undefined);
  const next = await recapture(12, signal, true);
  assert.equal(next.display.id, 12);
  assert.deepEqual(
    readScreen.mock.calls.map((call) => call.arguments[0]),
    [displays[0].bounds],
  );
  assert.equal(ready(), false);
  assert.equal(grant(), null);
});

test('자동 캡처는 커서 위치와 무관하게 원래 모니터를 읽고 화면 공유 권한을 열지 않는다', async () => {
  const { recapture, ready, captured, grant } = setupPanel();
  readScreen.mock.resetCalls();
  own.setContentProtection.mock.resetCalls();
  const result = await recapture(12, new AbortController().signal);
  assert.equal(result.display.id, 12);
  assert.equal(result.frame.rgba.byteLength, 160 * 90 * 4);
  assert.deepEqual(
    readScreen.mock.calls.map((c) => c.arguments[0]),
    [displays[0].bounds],
  );
  assert.deepEqual(
    own.setContentProtection.mock.calls.map((c) => c.arguments[0]),
    [true, false],
  );
  assert.equal(ready(), false);
  assert.equal(grant(), null);
  assert.equal(captured.mock.callCount(), 0);
});

test('원래 모니터가 사라지면 다른 모니터를 대신 캡처하지 않는다', async () => {
  const { recapture } = setupPanel();
  readScreen.mock.resetCalls();
  assert.equal(await recapture(99, new AbortController().signal), undefined);
  assert.equal(readScreen.mock.callCount(), 0);
});

test('자동 캡처 도중 패널을 숨기면 캡처하지 않고 제외 설정을 복원한다', async () => {
  const { panel, recapture } = setupPanel();
  own.setContentProtection.mock.resetCalls();
  const excluded = Promise.withResolvers();
  own.setContentProtection.mock.mockImplementationOnce(() => excluded.resolve());
  readScreen.mock.resetCalls();
  const result = recapture(12, new AbortController().signal);
  await excluded.promise;
  panel.emit('hide');
  assert.equal(await result, undefined);
  assert.equal(readScreen.mock.callCount(), 0);
  assert.deepEqual(
    own.setContentProtection.mock.calls.map((c) => c.arguments[0]),
    [true, false],
  );
});

test('수동 캡처는 대상 조회부터 이미지 복사 종료까지 음성 위임과 겹치지 않는다', async () => {
  const { frame, select, grant, busy, finish } = setupPanel();
  const pending = select(frame, target);
  assert.equal(busy(), true);
  const id = await pending;
  assert.equal(grant().video.id, target.id);
  assert.equal(busy(), true);
  finish(frame, id);
  assert.equal(busy(), false);
});

test('개발 패널에서 선택한 외부 창의 영상만 한 번 허용한다', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { panel, frame, ready, list, select, grant } = setupPanel();
  assert.deepEqual(await list({}), []);
  assert.deepEqual(await list(frame), [target]);
  assert.deepEqual(getSources.mock.calls.at(-1).arguments[0], {
    types: ['window'],
    thumbnailSize: { width: 0, height: 0 },
  });
  assert.equal(await select({}, target), false);
  assert.equal(await select(frame, { ...target, name: '이전 제목' }), false);
  assert.equal(await select(frame, { id: 'window:80:0', name: '닫힌 창' }), false);
  assert.equal(grant(), null);
  assert.ok(await select(frame, target));
  assert.equal(grant({ userGesture: false }), null);
  assert.equal(grant({ audioRequested: true }), null);
  assert.equal(grant({ frame: {} }), null);
  assert.equal(grant().video.id, target.id);
  assert.equal(grant(), null);
  await select(frame, target);
  t.mock.timers.tick(5001);
  assert.equal(ready(), false);
  await select(frame, target);
  panel.emit('hide');
  assert.equal(grant(), null);
});

test('마우스가 있는 모니터의 ID를 찾아 한 번만 허용하고 복사가 끝날 때 창 보호를 복구한다', async () => {
  const { frame, select, grant, finish, panel, captured } = setupPanel();
  own.setContentProtection.mock.resetCalls();
  assert.equal(await select({}, 'screen'), false);
  const id = await select(frame, 'screen');
  assert.deepEqual(getSources.mock.calls.at(-1).arguments[0], {
    types: ['screen'],
    thumbnailSize: { width: 0, height: 0 },
  });
  assert.equal(grant().video.id, 'screen:1:0');
  assert.deepEqual(captured.mock.calls.at(-1).arguments, [id, displays[1]]);
  assert.equal(grant(), null);
  const changes = () => own.setContentProtection.mock.calls.map((call) => call.arguments[0]);
  assert.deepEqual(changes(), [true]);
  finish(frame, id);
  assert.deepEqual(changes(), [true, false]);
  await select(frame, 'screen');
  finish(frame, id);
  assert.deepEqual(changes(), [true, false, true]);
  panel.emit('hide');
  assert.deepEqual(changes(), [true, false, true, false]);
  assert.equal(grant(), null);
});

test('여러 모니터에서 대상 ID를 찾을 수 없으면 다른 화면을 캡처하지 않는다', async () => {
  const { frame, select, grant } = setupPanel();
  getSources.mock.mockImplementationOnce(async () => [{ id: 'screen:0:0', display_id: '' }]);
  assert.equal(await select(frame, 'screen'), false);
  assert.equal(grant(), null);
});

test('단일 모니터에서 display_id가 비어도 입력 대상 모니터를 유지한다', async (t) => {
  const { screen } = await import('electron');
  t.mock.method(screen, 'getAllDisplays', () => [displays[1]]);
  getSources.mock.mockImplementationOnce(async () => [{ id: 'screen:0:0', display_id: '' }]);
  const { frame, select, grant, captured, finish } = setupPanel();
  const id = await select(frame, 'screen');
  assert.equal(grant().video.id, 'screen:0:0');
  assert.deepEqual(captured.mock.calls.at(-1).arguments, [id, displays[1]]);
  finish(frame, id);
});

test('첫 프레임 오류는 같은 스트림에서 한 번만 다시 읽고 권한을 다시 요청하지 않는다', async (t) => {
  const track = { readyState: 'live', stop: t.mock.fn() };
  const frame = { width: 640, height: 360, close: t.mock.fn() };
  const drawImage = t.mock.fn();
  const canvas = { getContext: () => ({ drawImage }) };
  const finish = t.mock.fn();
  globalThis.window = { windowCapture: { select: async () => 9, finish } };
  navigator.mediaDevices = {
    getDisplayMedia: t.mock.fn(async () => ({
      getVideoTracks: () => [track],
      getTracks: () => [track],
    })),
  };
  let attempts = 0;
  globalThis.ImageCapture = class {
    async grabFrame() {
      if (++attempts === 1) throw new DOMException('첫 프레임', 'UnknownError');
      return frame;
    }
  };
  assert.equal(await captureFrame('screen', canvas, new AbortController().signal), 9);
  assert.equal(navigator.mediaDevices.getDisplayMedia.mock.callCount(), 1);
  assert.equal(attempts, 2);
  assert.equal(drawImage.mock.callCount(), 1);
  assert.equal(frame.close.mock.callCount(), 1);
  assert.equal(track.stop.mock.callCount(), 1);
  assert.equal(finish.mock.callCount(), 1);
});

for (const stage of ['선택', '스트림', '프레임']) {
  test(stage + ' 응답이 없어도 시간 제한으로 종료하고 뒤늦게 도착한 자원을 해제한다', async (t) => {
    const deadline = new AbortController();
    t.mock.method(AbortSignal, 'timeout', (ms) => {
      assert.equal(ms, 8000);
      return deadline.signal;
    });
    const waiting = Promise.withResolvers();
    const started = Promise.withResolvers();
    function response(name, data) {
      if (stage !== name) return Promise.resolve(data);
      started.resolve();
      return waiting.promise.then(() => data);
    }
    const track = { stop: t.mock.fn() };
    const stream = { getVideoTracks: () => [track], getTracks: () => [track] };
    const frame = { close: t.mock.fn() };
    const finish = t.mock.fn(async () => {});
    globalThis.window = { windowCapture: { select: () => response('선택', 8), finish } };
    navigator.mediaDevices = { getDisplayMedia: () => response('스트림', stream) };
    globalThis.ImageCapture = class {
      grabFrame() {
        return response('프레임', frame);
      }
    };
    const pending = captureFrame('screen', {}, new AbortController().signal);
    await started.promise;
    deadline.abort(new DOMException('시간 초과', 'TimeoutError'));
    await assert.rejects(pending, { name: 'TimeoutError' });
    waiting.resolve();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(finish.mock.callCount(), 1);
    assert.equal(track.stop.mock.callCount(), stage === '선택' ? 0 : 1);
    assert.equal(frame.close.mock.callCount(), stage === '프레임' ? 1 : 0);
  });
}

test('화면 권한 요청이 실패해도 창 제외를 해제한다', async (t) => {
  const finish = t.mock.fn();
  globalThis.window = { windowCapture: { select: async () => 4, finish } };
  navigator.mediaDevices = {
    getDisplayMedia: async () => {
      throw new Error('거절');
    },
  };
  await assert.rejects(captureFrame('screen', {}, new AbortController().signal), /거절/);
  assert.deepEqual(finish.mock.calls[0].arguments, [4]);
});

test('프레임을 가져오는 중 창을 닫아도 트랙과 이미지가 해제되고 화면에 그리지 않는다', async (t) => {
  const abort = new AbortController();
  const track = { stop: t.mock.fn() };
  const frame = { width: 640, height: 360, close: t.mock.fn() };
  const drawImage = t.mock.fn();
  const canvas = { getContext: () => ({ drawImage }) };
  const waiting = Promise.withResolvers();
  const started = Promise.withResolvers();
  const finish = t.mock.fn();
  globalThis.window = { windowCapture: { select: async () => 1, finish } };
  navigator.mediaDevices = {
    getDisplayMedia: async (options) => {
      assert.deepEqual(options, { video: true, audio: false });
      return { getVideoTracks: () => [track], getTracks: () => [track] };
    },
  };
  globalThis.ImageCapture = class {
    grabFrame() {
      started.resolve();
      return waiting.promise;
    }
  };
  const pending = captureFrame(target, canvas, abort.signal);
  await started.promise;
  abort.abort();
  assert.equal(track.stop.mock.callCount(), 1);
  waiting.resolve(frame);
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(drawImage.mock.callCount(), 0);
  assert.equal(frame.close.mock.callCount(), 1);
  assert.equal(finish.mock.callCount(), 1);
});
