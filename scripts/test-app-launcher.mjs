import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setAlwaysAllow } from '../src/approval/settings.ts';
import { createAppLauncher } from '../src/task/appLauncher.ts';
import { createAppCandidateLookup, createAppLookup, matchStartApp } from '../src/task/appLookup.ts';
import { withCodexSlot } from '../src/task/codex.ts';

const request = { names: ['별 여행 2', 'Star Journey 2'], taskNumber: 7, onStatus() {} };
const command = { kind: 'command', details: '실행' };
const missing = () => ({ windows: [], running: false });
const signal = () => new AbortController().signal;

test('시작 메뉴에서 앱별 목록 없이 표시명과 실행 파일명을 양방향으로 찾는다', () => {
  const apps = [
    { Name: '소리 편집기', Executable: 'AudioStudio' },
    { Name: 'Orbit Writer 3', Executable: 'ow3' },
    { Name: '새 그림판', Executable: 'Sketch' },
  ];
  for (const { Name, Executable } of apps) {
    const expected = { product: Executable, aliases: [Name] };
    assert.deepEqual(matchStartApp([Name.replaceAll(' ', '')], apps), expected);
    assert.deepEqual(matchStartApp([Executable.toUpperCase()], apps), expected);
  }
  assert.equal(matchStartApp(['Audio'], apps), undefined);
  assert.equal(matchStartApp(['ow2'], apps), undefined);
  assert.equal(
    matchStartApp(['Sketch'], [...apps, { Name: '다른 그림판', Executable: 'Sketch' }]),
    undefined,
  );
  assert.equal(matchStartApp(['ow3'], [{ Name: 'Orbit Writer 4', Executable: 'ow3' }]), undefined);
  assert.equal(matchStartApp(['ow3'], [{ Name: 'C:/fake', Executable: 'ow3' }]), undefined);
});

test('설치·실행 근거가 있는 앱은 별칭이 없어도 제품명을 돌려준다', async (t) => {
  t.after(() => setAlwaysAllow(false));
  setAlwaysAllow(true);
  const names = ['별 여행 투', 'Star Journey 2'];
  for (const source of ['installed', 'running']) {
    const run = t.mock.fn(async () => ({
      status: 'completed',
      commandSucceeded: true,
      text: JSON.stringify({ product: 'Star Journey 2', source }),
    }));
    const lookup = createAppCandidateLookup('test', run);
    const session = signal();
    assert.deepEqual(await lookup(names, session), { product: 'Star Journey 2', aliases: [] });
    const [, task, received] = run.mock.calls[0].arguments;
    assert.equal(received, session);
    assert.ok(task.instruction.includes(JSON.stringify(names)));
    assert.equal(task.outputSchema.additionalProperties, false);
    for (const kind of ['command', 'permissions', 'files', 'network']) {
      assert.equal(await task.askApproval({ ...command, kind }, session), 'cancel');
    }
  }
});

test('동일 제품의 통용 표기만 남기고 한 글자, 경로, 명령, 다른 판본은 제외한다', async () => {
  for (const [product, aliases, expected] of [
    [
      'Sky Chat',
      ['하늘챗', '하챗', '하챗', '하 ', 'Sky Chat', 'C:/Sky', 'Chat.exe', 'Chat --launch', null, 1],
      ['하늘챗', '하챗'],
    ],
    [
      'Star Journey 2',
      ['별 여행 투', '별여행 2', '별 여행 3', 'Star Journey'],
      ['별 여행 투', '별여행 2'],
    ],
    ['Sky Chat', '하늘챗', []],
  ]) {
    const lookup = createAppCandidateLookup('test', async () => ({
      status: 'completed',
      commandSucceeded: true,
      text: JSON.stringify({ product, aliases, source: 'installed' }),
    }));
    assert.deepEqual(await lookup([product], signal()), { product, aliases: expected });
  }
});

test('앱 조회가 모호하거나 근거·형식·판본이 맞지 않으면 후보를 제시하지 않는다', async () => {
  const found = { product: 'Star Journey 2', source: 'installed' };
  const success = { status: 'completed', commandSucceeded: true, text: JSON.stringify(found) };
  for (const result of [
    { status: 'cancelled' },
    { status: 'approvalRequired' },
    { ...success, commandSucceeded: false },
    { ...success, text: '잘못된 응답' },
    ...[
      { product: null, source: null },
      { ...found, source: 'guess' },
      { ...found, product: 'Star Journey 3' },
      { ...found, product: 'C:/Game/Star Journey 2.exe' },
      { ...found, product: 'Star Journey 2 --launch' },
    ].map((data) => ({ ...success, text: JSON.stringify(data) })),
  ]) {
    const lookup = createAppCandidateLookup('test', async () => result);
    assert.equal(await lookup(request.names, signal()), undefined);
  }
});

test('앱 후보 조회 전에 잘못된 입력을 걸러내고 취소 뒤 도착한 결과는 폐기한다', async (t) => {
  const session = new AbortController();
  const run = t.mock.fn(async () => {
    session.abort();
    return {
      status: 'completed',
      commandSucceeded: true,
      text: '{"product":"Star Journey 2","source":"running"}',
    };
  });
  const lookup = createAppCandidateLookup('test', run);
  assert.equal(await lookup(['app --flag'], session.signal), undefined);
  await assert.rejects(lookup(request.names, session.signal), { name: 'AbortError' });
  await assert.rejects(lookup(request.names, session.signal), { name: 'AbortError' });
  assert.equal(run.mock.callCount(), 1);
});

test('앱 이름 조회는 항상 허용 상태에서도 추가 권한을 받지 않는다', async (t) => {
  t.after(() => setAlwaysAllow(false));
  setAlwaysAllow(true);
  const run = async (_, task, review) => {
    for (const kind of ['command', 'permissions', 'files', 'network']) {
      assert.equal(await task.askApproval({ ...command, kind }, review), 'cancel');
    }
    return { status: 'cancelled' };
  };
  const lookup = createAppLookup('test', run)(request.names, () => {});
  assert.match((await lookup(assert.fail, signal())).error, /추가 권한/);
});

test('실제 조회 근거가 없거나 경로·런처·다른 판본을 반환하면 후보로 쓰지 않는다', async (t) => {
  const find = t.mock.fn(missing);
  const candidate = { pid: 123, executable: 'StarJourney2.exe' };
  for (const [commandSucceeded, data] of [
    [false, candidate],
    [true, { ...candidate, pid: 0 }],
    [true, { ...candidate, executable: 'C:/Game/StarJourney2.exe' }],
    [true, { ...candidate, executable: 'StarJourney2Launcher.exe' }],
    [true, { ...candidate, executable: 'StarJourney1.exe' }],
    [true, { ...candidate, executable: 'Game.exe & other.exe' }],
  ]) {
    const run = async () => ({ status: 'completed', commandSucceeded, text: JSON.stringify(data) });
    const lookup = createAppLookup('test', run)(request.names, () => {});
    assert.ok((await lookup(find, signal())).error);
  }
  assert.equal(find.mock.callCount(), 0);
});

test('앱을 열어 달라는 요청에서도 Codex가 다른 이름으로 기존 창을 찾으면 중복 실행하지 않는다', async (t) => {
  const candidate = { pid: 123, executable: 'JourneyGame2-Win64-Shipping.exe' };
  const windows = [{ root: 45, pid: 123 }];
  const run = t.mock.fn(async () => ({
    status: 'completed',
    commandSucceeded: true,
    text: JSON.stringify(candidate),
  }));
  const open = createAppLauncher('test', run, assert.fail)(request);
  const find = (process) => {
    if (!process) return missing();
    assert.deepEqual(process, candidate);
    return { windows, running: true };
  };
  assert.deepEqual(await open(find, signal()), { windows, launched: false, identified: true });
  assert.equal(run.mock.callCount(), 1);
});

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

test('같은 앱은 실행과 취소 정리 중에만 차단하고 재요청 시 승인을 다시 묻는다', async (t) => {
  const session = new AbortController();
  const accepted = Promise.withResolvers();
  const cleanup = Promise.withResolvers();
  const ask = t.mock.fn(async () => 'decline');
  ask.mock.mockImplementationOnce(async () => 'accept');
  const run = t.mock.fn(async (_, task, launchSignal) => {
    const first = await task.askApproval(command, launchSignal);
    if (first === 'cancel') return { status: 'cancelled' };
    const next = await task.askApproval(command, launchSignal);
    accepted.resolve([first, next]);
    await cleanup.promise;
    return { status: 'cancelled' };
  });
  const prepare = createAppLauncher('test', run, ask);
  const opening = prepare(request)(missing, session.signal);
  const retry = prepare({ ...request, names: ['StarJourney2'], taskNumber: 8 });
  assert.deepEqual(await accepted.promise, ['accept', 'cancel']);
  assert.match((await retry(missing, signal())).error, /중복/);
  session.abort();
  const cancelled = assert.rejects(opening, { name: 'AbortError' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(run.mock.calls[0].arguments[2].aborted, true);
  assert.match((await retry(missing, signal())).error, /중복/);
  assert.equal(run.mock.callCount(), 1);
  cleanup.resolve();
  await cancelled;
  assert.deepEqual(await retry(missing, signal()), { stopped: 'cancelled' });
  assert.equal(ask.mock.callCount(), 2);
  assert.equal(ask.mock.calls[1].arguments[0].taskNumber, 8);
  assert.equal(run.mock.callCount(), 2);
});

test(
  '승인 뒤 실행 실패가 확인되면 대기를 끝내고 재요청 시 시작 중인 프로세스를 기다린다',
  { timeout: 5000 },
  async (t) => {
    const run = t.mock.fn(async (_, task, review) => {
      assert.equal(await task.askApproval(command, review), 'accept');
      return { status: 'failed' };
    });
    const prepare = createAppLauncher('test', run, async () => 'accept');
    assert.match((await prepare(request)(missing, signal())).error, /실행에 실패/);

    const windows = [{ hidden: false }];
    const find = t.mock.fn(() => ({ windows, running: true }));
    find.mock.mockImplementationOnce(missing);
    find.mock.mockImplementationOnce(() => ({ windows: [], running: true }), 1);
    const retry = prepare({ ...request, taskNumber: 8 });
    assert.deepEqual(await retry(find, signal()), { windows, launched: true });
    assert.equal(run.mock.callCount(), 2);
  },
);

test('45초 동안 창을 찾지 못하면 자동 재시도 없이 다음 요청에서 바로 다시 연다', async (t) => {
  t.mock.timers.enable({ apis: ['Date'] });
  const watching = Promise.withResolvers();
  const run = t.mock.fn(async (_, task, review) => {
    assert.equal(await task.askApproval(command, review), 'accept');
    return { status: 'completed', text: '실행 요청을 보냈어.' };
  });
  const prepare = createAppLauncher('test', run, async () => 'accept');
  const open = prepare({
    ...request,
    onStatus(_, label) {
      if (label) watching.resolve();
    },
  });
  const opening = open(missing, signal());
  await watching.promise;
  t.mock.timers.tick(45_000);
  assert.match((await opening).error, /창을 확인하지 못/);
  assert.equal(run.mock.callCount(), 1);

  const retry = prepare({ ...request, taskNumber: 8 });
  const windows = [{ hidden: false }];
  const find = t.mock.fn(() => ({ windows, running: true }));
  find.mock.mockImplementationOnce(missing);
  assert.deepEqual(await retry(find, signal()), { windows, launched: true });
  assert.equal(run.mock.callCount(), 2);
});

test('Codex 호출이 동기 예외로 끝나도 같은 앱을 바로 다시 요청할 수 있다', async (t) => {
  const run = t.mock.fn(async () => ({ status: 'cancelled' }));
  run.mock.mockImplementationOnce(() => {
    throw new Error('호출 실패');
  });
  const prepare = createAppLauncher('test', run, assert.fail);
  await assert.rejects(prepare(request)(missing, signal()), /호출 실패/);
  const retry = prepare({ ...request, taskNumber: 8 });
  assert.deepEqual(await retry(missing, signal()), { stopped: 'cancelled' });
  assert.equal(run.mock.callCount(), 2);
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
