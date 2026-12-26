import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mock, test } from 'node:test';
import { captureWindow } from '../app/lib/capture.ts';

// 실제 창 목록이나 화면을 읽지 않고 IPC와 한 프레임 캡처를 확인한다.
const target = { id: 'window:50:0', name: '테스트 창' };
const getSources = mock.fn(async () => [
  { id: 'window:10:0', name: '음성 패널' },
  { id: 'window:20:1', name: '아바타' },
  { id: 'screen:0:0', name: '전체 화면' },
  { ...target, thumbnail: '전달하면 안 되는 정보' },
]);
mock.module('electron', {
  namedExports: {
    BrowserWindow: { getAllWindows: () => [{ getMediaSourceId: () => 'window:10:1' }] },
    desktopCapturer: { getSources },
  },
});
const { setupWindowCapture } = await import('../src/computerUse/capture.ts');

test('개발 패널에서 선택한 외부 창의 영상만 한 번 허용한다', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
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
  const ready = setupWindowCapture(panel, frame.url, (event) => event === frame);
  const list = handlers['capture:list'];
  const select = handlers['capture:select'];
  assert.deepEqual(await list({}), []);
  assert.deepEqual(await list(frame), [target]);
  assert.deepEqual(getSources.mock.calls[0].arguments[0], {
    types: ['window'],
    thumbnailSize: { width: 0, height: 0 },
  });
  assert.equal(await select({}, target), false);
  assert.equal(await select(frame, { ...target, name: '이전 제목' }), false);
  assert.equal(await select(frame, { id: 'window:80:0', name: '닫힌 창' }), false);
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
  assert.equal(grant(), null);
  assert.equal(await select(frame, target), true);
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

test('프레임을 가져오는 중 창을 닫아도 트랙과 이미지가 해제되고 화면에 그리지 않는다', async (t) => {
  const abort = new AbortController();
  const track = { stop: t.mock.fn() };
  const frame = { width: 640, height: 360, close: t.mock.fn() };
  const drawImage = t.mock.fn();
  const canvas = { getContext: () => ({ drawImage }) };
  const waiting = Promise.withResolvers();
  const started = Promise.withResolvers();
  globalThis.window = { windowCapture: { select: async () => true } };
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
  const pending = captureWindow(target, canvas, abort.signal);
  await started.promise;
  abort.abort();
  assert.equal(track.stop.mock.callCount(), 1);
  waiting.resolve(frame);
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(drawImage.mock.callCount(), 0);
  assert.equal(frame.close.mock.callCount(), 1);
});
