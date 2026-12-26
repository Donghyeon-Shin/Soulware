import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setAlwaysAllow } from '../src/approval/settings.ts';
import { createAppLauncher } from '../src/task/appLauncher.ts';
import { withCodexSlot } from '../src/task/codex.ts';

const request = { names: ['별 여행 2', 'Star Journey 2'], taskNumber: 7, onStatus() {} };
const command = { kind: 'command', details: '실행' };
const missing = () => ({ windows: [], running: false });
const signal = () => new AbortController().signal;

test('실행 명령만 사용자에게 묻고 거절하면 작업을 취소한다', async (t) => {
  const ask = t.mock.fn(async () => 'decline');
  for (const kind of ['command', 'permissions', 'files', 'network']) {
    const run = async (_, task, review) => {
      assert.equal(await task.askApproval({ ...command, kind }, review), 'cancel');
      return { status: 'cancelled' };
    };
    const open = createAppLauncher('test', run, ask)(request);
    assert.deepEqual(await open(missing, signal()), { stopped: 'cancelled' });
  }
  assert.equal(ask.mock.callCount(), 1);
  assert.deepEqual(ask.mock.calls[0].arguments[0], { ...command, taskNumber: 7 });
});

test('항상 허용이어도 앱 실행은 취소되지 않은 단일 명령만 자동 승인한다', async (t) => {
  t.after(() => setAlwaysAllow(false));
  setAlwaysAllow(true);
  const ask = t.mock.fn(async () => 'decline');
  const statuses = [];
  let launched = false;
  const run = async (_, task, review) => {
    for (const kind of ['permissions', 'files', 'network']) {
      assert.equal(await task.askApproval({ ...command, kind }, review), 'cancel');
    }
    assert.equal(await task.askApproval(command, AbortSignal.abort()), 'cancel');
    assert.equal(await task.askApproval(command, review), 'accept');
    launched = true;
    assert.equal(await task.askApproval(command, review), 'cancel');
    return { status: 'completed' };
  };
  const open = createAppLauncher(
    'test',
    run,
    ask,
  )({
    ...request,
    onStatus: (status) => statuses.push(status),
  });
  const windows = [{ hidden: false }];
  const find = () => (launched ? { windows, running: true } : missing());
  assert.deepEqual(await open(find, signal()), { windows, launched: true });
  assert.equal(ask.mock.callCount(), 0);
  assert.ok(!statuses.includes('awaitingApproval'));
});

test('승인 대기 중 앱이 이미 실행됐으면 명령을 허용하지 않는다', async () => {
  let running = false;
  const run = async (_, task, review) => {
    assert.equal(await task.askApproval(command, review), 'cancel');
    return { status: 'cancelled' };
  };
  const open = createAppLauncher('test', run, async () => {
    running = true;
    return 'accept';
  })(request);
  assert.deepEqual(await open(() => ({ windows: [], running }), signal()), {
    stopped: 'cancelled',
  });
});

test('대상 창을 찾지 못하면 Codex의 성공 보고만으로 완료 처리하지 않는다', async () => {
  const run = async () => ({ status: 'completed', text: '열었어.', commandSucceeded: true });
  const open = createAppLauncher('test', run, assert.fail)(request);
  assert.match((await open(missing, signal())).error, /확인하지 못/);
});

test('승인 후 Codex가 먼저 응답해도 대상 창이 나타날 때까지 기다린다', async () => {
  let replied = false;
  const run = async (_, task, review) => {
    assert.equal(await task.askApproval(command, review), 'accept');
    replied = true;
    return { status: 'completed', text: '실행 요청을 보냈어.' };
  };
  const open = createAppLauncher('test', run, async () => 'accept')(request);
  const windows = [{ hidden: false }];
  const find = () => (replied ? { windows, running: true } : missing());
  assert.deepEqual(await open(find, signal()), { windows, launched: true });
});

test('승인은 한 명령에만 적용하고 창 확인 중 취소해도 같은 앱의 재실행을 막는다', async (t) => {
  const session = new AbortController();
  const accepted = Promise.withResolvers();
  const ask = t.mock.fn(async () => 'accept');
  const run = t.mock.fn(async (_, task, launchSignal) => {
    const first = await task.askApproval(command, launchSignal);
    const next = await task.askApproval(command, launchSignal);
    accepted.resolve([first, next]);
    return { status: 'completed' };
  });
  const prepare = createAppLauncher('test', run, ask);
  const opening = prepare(request)(missing, session.signal);
  const retry = prepare({ ...request, names: ['StarJourney2'] });
  assert.deepEqual(await accepted.promise, ['accept', 'cancel']);
  assert.match((await retry(missing, signal())).error, /중복/);
  session.abort();
  await assert.rejects(opening, { name: 'AbortError' });
  assert.equal(run.mock.calls[0].arguments[2].aborted, true);
  assert.match((await retry(missing, signal())).error, /중복/);
  assert.equal(ask.mock.callCount(), 1);
  assert.equal(run.mock.callCount(), 1);
});

test('승인 전 취소하면 Codex 실행 자리와 중복 방지 상태를 모두 해제한다', async () => {
  const session = new AbortController();
  const run = async (_, task, launchSignal) => {
    await new Promise((resolve) => launchSignal.addEventListener('abort', resolve, { once: true }));
    assert.equal(await task.askApproval(command, launchSignal), 'cancel');
    return { status: 'cancelled' };
  };
  const prepare = createAppLauncher('test', run, assert.fail);
  const open = withCodexSlot(prepare(request));
  const other = withCodexSlot(prepare({ ...request, names: ['Other'] }));
  const anotherSession = new AbortController();
  const first = open(missing, session.signal);
  const second = other(missing, anotherSession.signal);
  assert.match((await open(missing, signal())).error, /다른 작업/);
  session.abort();
  await assert.rejects(first, { name: 'AbortError' });
  const next = open(missing, anotherSession.signal);
  anotherSession.abort();
  await assert.rejects(second, { name: 'AbortError' });
  await assert.rejects(next, { name: 'AbortError' });
});
