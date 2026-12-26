import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import { taskLabel } from '../app/lib/status/taskLabels.ts';
import { analyzeTask } from '../src/task/analyze.ts';
import { createTaskManager } from '../src/task/index.ts';
import { createAppLauncher } from '../src/task/appLauncher.ts';
import { startOrchestrator } from '../src/task/orchestrator.ts';

// 두 픽셀짜리 화면과 가상 입력으로 Main의 위임부터 재확인까지 검증한다.
const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAADklEQVR4nGNgZGL+D8IABjsCC5VwluUAAAAASUVORK5CYII=';
let escape;
const hotkey = {
  register: (_, stop) => {
    if (escape) return false;
    escape = stop;
    return true;
  },
  unregister: () => {
    escape = undefined;
  },
};
mock.module('electron', {
  namedExports: {
    globalShortcut: hotkey,
    screen: {
      getCursorScreenPoint: () => ({ x: 100, y: 100 }),
      getDisplayNearestPoint: () => ({ id: 42, bounds: { x: 0, y: 0, width: 640, height: 360 } }),
      dipToScreenRect: (_, bounds) => ({ ...bounds, width: 1280, height: 720 }),
    },
    nativeImage: {
      createFromBitmap(bitmap, size) {
        assert.deepEqual([...bitmap], [3, 2, 1, 255, 3, 2, 1, 255]);
        assert.deepEqual(size, { width: 2, height: 1 });
        return { toPNG: () => Buffer.from(png, 'base64') };
      },
    },
  },
});
const windows = {};
mock.module('../src/computerUse/windowsApp.ts', {
  namedExports: { createWindowsApp: () => windows },
});
const { setupComputerUse } = await import('../src/task/computerUse.ts');
const { prepareApp } = await import('../src/computerUse/prepareApp.ts');
const frame = (id) => ({
  id,
  width: 2,
  height: 1,
  rgba: Uint8Array.of(1, 2, 3, 255, 1, 2, 3, 255).buffer,
});
const click = { type: 'click', button: 'left', x: 0, y: 0 };
const propose = {
  status: 'completed',
  output: [{ type: 'computer_call', status: 'completed', call_id: 'test', actions: [click] }],
};
const answer = (text) => ({ status: 'completed', output: [], output_text: text });
const review = (status, reason, matched = null) =>
  answer(
    JSON.stringify({
      status,
      reason,
      matched,
      fact: reason,
      x: null,
      y: null,
      windowTitle: null,
      scrollY: null,
    }),
  );

const navigate = (status, reason = '항목 열기', observation = {}) =>
  answer(
    JSON.stringify({
      status,
      reason,
      fact: '목록이 보임',
      matched: null,
      windowTitle: status === 'open_row' ? '카카오톡' : null,
      x: 0,
      y: 0,
      scrollY: status === 'scroll' ? 300 : null,
      ...observation,
    }),
  );

function setup(t, ...responses) {
  const manager = createTaskManager();
  const session = new AbortController();
  const reports = [];
  const approvals = [];
  const create = t.mock.fn(async () => responses.shift());
  const capture = { busy: () => false, captureForTask: t.mock.fn(async () => frame(1)) };
  let offer = 0;
  const inputs = {
    busy: () => false,
    prepare: t.mock.fn(async () => ({ id: ++offer, title: '카카오톡' })),
    runTaskInput: t.mock.fn(async () => ({ message: '입력 전송', frame: frame(offer + 1) })),
    takeReview: t.mock.fn(() => {
      const [, , actions, , context] = inputs.prepare.mock.calls.at(-1).arguments;
      return { ...context, sent: [actions[0]], message: '입력 전송' };
    }),
    cancel: t.mock.fn(),
  };
  const ask = (request, signal) => {
    const { promise, resolve } = Promise.withResolvers();
    approvals.push({ request, signal, resolve });
    signal.addEventListener('abort', () => resolve('cancel'), { once: true });
    return promise;
  };
  const screen = setupComputerUse({ responses: { create } }, capture, inputs, ask, () => false);
  const launch = t.mock.fn(async () => ({ status: 'failed' }));
  const approve = t.mock.fn(async () => 'decline');
  const prepareLaunch = createAppLauncher('test', launch, approve);
  function execute(task) {
    return startOrchestrator(manager, task, {
      computerUse: screen,
      prepareApp,
      prepareLaunch,
      signal: session.signal,
      onUpdate: (report) => reports.push(report),
    }).report;
  }

  function start(mode = 'actions', change = {}) {
    const summary = {
      describe: '무슨 화면이야?',
      navigate: '카카오톡에서 소울 채팅방 열어 줘',
      actions: '버튼 눌러 줘',
    }[mode];
    const { id } = manager.create('task' + manager.list().length, summary);
    manager.startAnalysis(id, session.signal);
    const task = manager.applyAnalysis(id, {
      intent: 'new',
      executor: 'computerUse',
      screenMode: mode,
      targetApp: null,
      targetAppName: null,
      windowAction: null,
      windowMove: null,
      summary,
      targetTaskNumber: null,
      answerTo: null,
      question: null,
      ...change,
    });
    return execute(task);
  }
  t.after(() => {
    session.abort();
    assert.equal(escape, undefined);
  });
  return {
    start,
    execute,
    manager,
    session,
    create,
    inputs,
    capture,
    reports,
    approvals,
    screen,
    launch,
    approve,
  };
}

const winTest = process.platform === 'win32' ? test : test.skip;
const namedApp = { targetApp: '메모장', targetAppName: 'Notepad' };

function openWindow(t, state = {}) {
  const target = {
    root: 7,
    pid: 70,
    onDisplay: true,
    hidden: false,
    foreground: true,
    minimized: false,
    ...state,
  };
  Object.assign(windows, {
    find: t.mock.fn(() => ({ windows: [target], running: true })),
    inspect: t.mock.fn(() => ({ ...target })),
    foreground: () => target.root,
    restore: t.mock.fn(() => {
      target.minimized = false;
      target.hidden = false;
    }),
    minimize: t.mock.fn(() => {
      target.foreground = false;
      target.minimized = true;
      return true;
    }),
    activate: t.mock.fn(() => {
      target.foreground = true;
    }),
  });
  return target;
}

winTest(
  '앱 창만 요청하면 최소화 복원 후 실제 전경을 확인하고 화면 전송 없이 완료한다',
  async (t) => {
    openWindow(t, { minimized: true, foreground: false });
    const { start, reports, create, inputs, capture } = setup(t);
    const task = start('navigate', { ...namedApp, windowAction: 'show' });
    await flush();
    await t.waitFor(() => assert.equal(reports.at(-1)?.status, 'completed'));
    assert.deepEqual(windows.find.mock.calls[0].arguments, [
      ['메모장', 'Notepad'],
      { x: 0, y: 0, width: 1280, height: 720 },
    ]);
    assert.equal(windows.restore.mock.callCount(), 1);
    assert.deepEqual(windows.restore.mock.calls[0].arguments, [7, true]);
    assert.equal(windows.activate.mock.callCount(), 1);
    assert.equal(capture.captureForTask.mock.callCount() + create.mock.callCount(), 0);
    assert.equal(inputs.runTaskInput.mock.callCount(), 0);
    assert.equal(reports.at(-1).status, 'completed');
    assert.match(reports.at(-1).windowStatus, /최소화된 창 복원/);
    assert.ok(reports.every((report) => report.id === task.id));
    assert.doesNotMatch(JSON.stringify(reports), /"pid"|"root"/);
  },
);

winTest('숨겨진 기본 창은 표시한 뒤 전경을 확인하고 캡처 없이 완료한다', async (t) => {
  openWindow(t, { hidden: true, foreground: false });
  const { start, reports, create, capture } = setup(t);
  start('navigate', { ...namedApp, windowAction: 'show' });
  await t.waitFor(() => assert.equal(reports.at(-1)?.status, 'completed'));
  assert.deepEqual(windows.restore.mock.calls[0].arguments, [7, false]);
  assert.equal(windows.activate.mock.callCount(), 1);
  assert.match(reports.at(-1).windowStatus, /숨겨진 창 복원/);
  assert.equal(capture.captureForTask.mock.callCount() + create.mock.callCount(), 0);
});

const minimize = { ...namedApp, summary: '메모장 창을 숨겨 줘', windowAction: 'minimize' };

winTest('숨기기는 같은 창의 최소화를 확인하고 뒤에 노출된 화면을 캡처하지 않는다', async (t) => {
  const target = openWindow(t);
  const { start, reports, capture, create, inputs } = setup(t);
  start('navigate', minimize);
  await t.waitFor(() => assert.equal(reports.at(-1)?.status, 'completed'));
  assert.deepEqual(windows.minimize.mock.calls[0].arguments, [target.root]);
  assert.equal(target.foreground, false);
  assert.match(reports.at(-1).windowStatus, /창 최소화 확인/);
  for (const hidden of [false, true]) {
    target.hidden = hidden;
    target.minimized = !hidden;
    start('navigate', minimize);
    await flush();
    assert.equal(reports.at(-1).status, 'completed');
    assert.match(reports.at(-1).result, /이미 숨겨져/);
  }
  assert.equal(windows.minimize.mock.callCount(), 1);
  assert.equal(windows.activate.mock.callCount() + windows.restore.mock.callCount(), 0);
  assert.equal(create.mock.callCount() + capture.captureForTask.mock.callCount(), 0);
  assert.equal(inputs.runTaskInput.mock.callCount(), 0);
});

winTest('창 숨기기 도중 포커스만 잃거나 프로세스가 바뀌면 성공하지 않는다', async (t) => {
  const target = openWindow(t);
  const { start, reports, capture } = setup(t);
  windows.minimize.mock.mockImplementationOnce(() => {
    target.foreground = false;
    return true;
  });
  start('navigate', minimize);
  await t.waitFor(() => assert.equal(reports.at(-1)?.status, 'failed'), { timeout: 3000 });
  assert.match(reports.at(-1).error, /최소화됐는지/);
  windows.minimize.mock.mockImplementationOnce(() => {
    target.pid++;
    target.hidden = true;
    return true;
  });
  start('navigate', minimize);
  await t.waitFor(() => assert.equal(reports.length, 2));
  assert.equal(reports.at(-1).status, 'failed');
  assert.match(reports.at(-1).error, /대상 창이/);
  assert.equal(capture.captureForTask.mock.callCount(), 0);
});

const drag = {
  type: 'drag',
  path: [
    { x: 0, y: 0 },
    { x: 1, y: 0 },
  ],
};
const proposeDrag = { ...propose, output: [{ ...propose.output[0], actions: [drag] }] };
const move = { ...namedApp, summary: '메모장 창을 오른쪽으로 옮겨 줘', windowMove: 'right' };

winTest(
  '같은 창이 요청 방향으로 이동하면 실측값으로 완료하고 추가 이동은 새로 승인받는다',
  async (t) => {
    openWindow(t);
    const { start, inputs, approvals, create, reports, manager } = setup(
      t,
      proposeDrag,
      proposeDrag,
    );
    const message = '창 크기는 그대로이고 오른쪽 122px 이동했어요.';
    inputs.takeReview.mock.mockImplementationOnce(() => ({
      sent: [drag],
      windowDelta: { dx: 122, dy: 0 },
      message,
    }));
    const first = start('actions', move);
    await flush();
    assert.equal(reports.at(-1).status, 'awaitingApproval');
    assert.equal(inputs.runTaskInput.mock.callCount(), 0);
    approvals[0].resolve({ kind: 'pointer' });
    await flush();
    assert.equal(reports.at(-1).status, 'completed');
    assert.equal(reports.at(-1).result, message);
    assert.equal(create.mock.callCount(), 1);
    const second = start('actions', {
      ...move,
      intent: 'correct',
      targetTaskNumber: first.number,
      summary: '메모장 창을 오른쪽으로 조금 더 크게 옮겨 줘',
    });
    await flush();
    assert.equal(manager.get(second.id).analysis.intent, 'followUp');
    assert.match(create.mock.calls[1].arguments[0].input[0].content[0].text, /오른쪽 122px/);
    assert.equal(reports.at(-1).status, 'awaitingApproval');
    approvals[1].resolve('decline');
    await flush();
    assert.equal(reports.at(-1).status, 'cancelled');
    assert.equal(manager.get(first.id).status, 'completed');
    assert.equal(inputs.runTaskInput.mock.callCount(), 1);
  },
);

winTest(
  '창 이동 전에 모델이 완료를 주장하거나 클릭만 제안하면 성공 처리하거나 조작하지 않는다',
  async (t) => {
    openWindow(t);
    const { start, inputs, approvals, reports } = setup(
      t,
      review('completed', '이동 완료'),
      propose,
    );
    for (let i = 0; i < 2; i++) {
      start('actions', move);
      await flush();
      assert.equal(reports.at(-1).status, 'failed');
      assert.match(reports.at(-1).error, /드래그 위치/);
    }
    assert.equal(inputs.prepare.mock.callCount(), 0);
    assert.equal(approvals.length, 0);
  },
);

winTest(
  '창 이동을 확인할 수 없거나 방향이 다르면 성공 처리하거나 드래그를 반복하지 않는다',
  async (t) => {
    openWindow(t);
    for (const windowDelta of [
      undefined,
      { dx: 0, dy: 0 },
      { dx: -30, dy: 0 },
      { dx: 1, dy: 42 },
    ]) {
      const { start, inputs, approvals, create, reports } = setup(t, proposeDrag);
      inputs.takeReview.mock.mockImplementationOnce(() => ({
        sent: [drag],
        windowDelta,
        message: '드래그를 한 번 보냈어요.',
      }));
      start('actions', move);
      await flush();
      approvals[0].resolve({ kind: 'pointer' });
      await flush();
      assert.equal(reports.at(-1).status, 'failed');
      assert.match(reports.at(-1).error, /다시 옮기지 않았어요/);
      assert.equal(inputs.runTaskInput.mock.callCount(), 1);
      assert.equal(create.mock.callCount(), 1);
    }
  },
);

winTest('창 안의 드래그는 창이 움직였어도 화면으로 목표를 다시 판단한다', async (t) => {
  openWindow(t);
  const { start, inputs, approvals, create, reports } = setup(
    t,
    proposeDrag,
    review('completed', '항목 순서 변경 확인'),
  );
  inputs.takeReview.mock.mockImplementationOnce(() => ({
    sent: [drag],
    windowDelta: { dx: 18, dy: 0 },
    message: '오른쪽 18px 이동했어요.',
  }));
  start('actions', { ...namedApp, summary: '첫 번째 탭을 끌어서 맨 뒤로 옮겨 줘' });
  await flush();
  approvals[0].resolve({ kind: 'pointer' });
  await flush();
  assert.equal(create.mock.callCount(), 2);
  assert.match(JSON.stringify(create.mock.calls[1].arguments[0].input), /18px/);
  assert.equal(reports.at(-1).result, '항목 순서 변경 확인');
});

function launchScenario(t, ...responses) {
  const target = openWindow(t);
  const scenario = setup(t, ...responses);
  let running = false;
  windows.find.mock.mockImplementation(() => ({ running, windows: running ? [target] : [] }));
  scenario.launch.mock.mockImplementation(async (_, task, signal) => {
    const request = { kind: 'command', details: 'private-command' };
    if ((await task.askApproval(request, signal)) !== 'accept') return { status: 'cancelled' };
    running = true;
    // 게임은 이미 떴지만 Codex가 아직 답변을 생성 중인 경우
    await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
    return { status: 'cancelled' };
  });
  return scenario;
}

winTest('게임은 Codex로 한 번만 실행하고 최종 답변보다 먼저 뜬 실제 창으로 완료한다', async (t) => {
  const { start, launch, approve, reports, capture, create, screen } = launchScenario(t);
  approve.mock.mockImplementationOnce(async () => 'accept');
  const task = start(null, {
    executor: 'codex',
    targetApp: '별 여행 2',
    targetAppName: 'Star Journey 2',
    windowAction: 'open',
    summary: '별 여행 2 켜 줘',
  });
  assert.equal(screen.busy(), false);
  await t.waitFor(() => assert.equal(reports.at(-1)?.status, 'completed'));
  assert.equal(launch.mock.callCount(), 1);
  assert.match(launch.mock.calls[0].arguments[1].instruction, /Star Journey 2/);
  assert.equal(launch.mock.calls[0].arguments[2].aborted, true);
  assert.equal(approve.mock.callCount(), 1);
  assert.equal(approve.mock.calls[0].arguments[0].taskNumber, task.number);
  assert.equal(capture.captureForTask.mock.callCount() + create.mock.callCount(), 0);
  assert.ok(reports.every((r) => r.id === task.id && r.selectedExecutor === 'codex'));
  assert.deepEqual(
    reports.map((r) => r.status),
    ['awaitingApproval', 'running', 'completed'],
  );
  assert.match(reports.at(-1).liveResult.content, /별 여행 2 창/);
  assert.doesNotMatch(JSON.stringify(reports), /private-command/);
});

const newBrowser = {
  executor: 'codex',
  targetApp: '크롬',
  targetAppName: 'Google Chrome',
  windowAction: 'newWindow',
  summary: '크롬 새 창을 하나 열고 맨 앞에 띄워 줘',
};

winTest(
  '다른 모니터에서도 같은 프로세스의 세 번째 창이 전경에 뜨면 새 창 열기를 완료한다',
  async (t) => {
    const added = openWindow(t, { onDisplay: false });
    const existing = [
      { ...added, root: 1 },
      { ...added, root: 2, foreground: false },
    ];
    const { start, launch, approve, reports, create, capture } = setup(t);
    let list = existing;
    windows.find.mock.mockImplementation(() => ({ running: true, windows: list }));
    approve.mock.mockImplementationOnce(async () => 'accept');
    launch.mock.mockImplementationOnce(async (_, task, signal) => {
      const choice = await task.askApproval({ kind: 'command', details: 'open' }, signal);
      if (choice === 'accept') list = [...existing, added];
      return { status: 'completed', text: '실행 요청' };
    });
    start(null, newBrowser);
    await t.waitFor(() => assert.equal(reports.at(-1)?.status, 'completed'));
    assert.equal(approve.mock.callCount(), 1);
    assert.equal(launch.mock.callCount(), 1);
    assert.match(launch.mock.calls[0].arguments[1].instruction, /독립된 새 창/);
    assert.equal(windows.inspect.mock.calls.at(-1).arguments[0], added.root);
    assert.match(reports.at(-1).result, /새 창/);
    assert.equal(create.mock.callCount() + capture.captureForTask.mock.callCount(), 0);
  },
);

winTest('기존 창만 보이면 Codex가 새 창을 열었다고 답해도 성공하지 않는다', async (t) => {
  openWindow(t);
  const { start, launch, reports } = setup(t);
  launch.mock.mockImplementationOnce(async () => ({ status: 'completed', text: '열었어' }));
  start(null, newBrowser);
  await flush();
  assert.equal(reports.at(-1).status, 'failed');
  assert.equal(windows.activate.mock.callCount() + windows.restore.mock.callCount(), 0);
});

winTest('새 창이 여러 개 생겨 어느 창인지 확인한 뒤에는 추가 창을 만들지 않는다', async (t) => {
  const target = openWindow(t);
  const { start, launch, reports } = setup(t);
  const old = { ...target, root: 1, foreground: false };
  windows.find.mock.mockImplementationOnce(() => ({ running: true, windows: [old] }));
  windows.find.mock.mockImplementation(() => ({
    running: true,
    windows: [old, target, { ...old, root: 8 }],
  }));
  launch.mock.mockImplementationOnce(async () => ({ status: 'completed' }));
  const first = start(null, newBrowser);
  await flush();
  assert.equal(reports.at(-1).status, 'clarifying');
  start(null, {
    ...newBrowser,
    intent: 'clarify',
    targetTaskNumber: first.number,
    answerTo: first.number,
  });
  await flush();
  assert.equal(reports.at(-1).status, 'completed');
  assert.equal(launch.mock.callCount(), 1);
});

winTest('준비용 앱 열기는 한 번 승인한 후 원래 목표를 새 화면으로 이어간다', async (t) => {
  const { start, approve, launch, reports, capture, create } = launchScenario(
    t,
    review('completed', '첫 줄 확인'),
  );
  approve.mock.mockImplementationOnce(async () => 'accept');
  const goal = '메모장에서 첫 줄을 읽어 줘';
  const task = start('navigate', { ...namedApp, windowAction: 'prepare', summary: goal });
  await t.waitFor(() => assert.equal(reports.at(-1)?.status, 'completed'));
  assert.equal(approve.mock.callCount(), 1);
  assert.equal(launch.mock.callCount(), 1);
  assert.doesNotMatch(launch.mock.calls[0].arguments[1].instruction, /첫 줄/);
  assert.equal(reports.filter((report) => report.status === 'awaitingApproval').length, 1);
  assert.ok(reports.every((report) => report.id === task.id));
  assert.equal(create.mock.calls[0].arguments[0].input[0].content[0].text, goal);
  assert.equal(capture.captureForTask.mock.callCount(), 1);
  assert.equal(reports.at(-1).result, '첫 줄 확인');
});

winTest('준비 승인 거절과 기존 창 조작에서는 새 실행이나 화면 전송이 없다', async (t) => {
  const { start, approve, launch, reports, capture } = launchScenario(t);
  start('navigate', { ...namedApp, windowAction: 'prepare' });
  await flush();
  assert.equal(reports.at(-1).status, 'cancelled');
  for (const windowAction of ['show', 'minimize', null]) {
    start('navigate', { ...namedApp, windowAction });
    await flush();
    assert.equal(reports.at(-1).status, 'failed');
  }
  assert.equal(launch.mock.callCount(), 1);
  assert.equal(approve.mock.callCount(), 1);
  assert.equal(capture.captureForTask.mock.callCount(), 0);
});

winTest('앱이 이미 실행 중이면 Codex 호출 없이 기존 창만 확인한다', async (t) => {
  const target = openWindow(t);
  const { start, launch, reports } = setup(t);
  const open = { ...namedApp, executor: 'codex', windowAction: 'open', summary: '메모장 켜 줘' };
  start(null, open);
  await flush();
  assert.equal(reports.at(-1).status, 'completed');
  windows.find.mock.mockImplementationOnce(() => ({
    running: true,
    windows: [{ ...target, root: 8, foreground: false }, target],
  }));
  start(null, open);
  await flush();
  assert.equal(reports.at(-1).status, 'completed');
  assert.equal(windows.activate.mock.callCount(), 0);
  windows.find.mock.mockImplementationOnce(() => ({ running: true, windows: [] }));
  start(null, open);
  await flush();
  assert.match(reports.at(-1).error, /트레이/);
  assert.equal(launch.mock.callCount(), 0);
});

winTest('가려진 앱을 활성화하고 원래 모니터의 새 캡처로 같은 위임의 탐색을 이어간다', async (t) => {
  const target = openWindow(t, { foreground: false });
  const { start, capture, inputs, reports, create } = setup(
    t,
    navigate('scroll'),
    review('completed', '확인했어.'),
  );
  const task = start('navigate', namedApp);
  await flush();
  assert.equal(capture.captureForTask.mock.callCount(), 0);
  await t.waitFor(() => assert.equal(reports.at(-1)?.status, 'completed'));
  assert.equal(windows.restore.mock.callCount(), 0);
  assert.equal(windows.activate.mock.callCount(), 1);
  assert.equal(capture.captureForTask.mock.calls[0].arguments[2], 42);
  assert.equal(inputs.prepare.mock.calls[0].arguments[5].root, target.root);
  assert.equal(create.mock.callCount(), 2);
  assert.deepEqual(
    reports.map((r) => [r.id, r.status]),
    [
      [task.id, 'running'],
      [task.id, 'completed'],
    ],
  );
  assert.equal(reports[0].liveResult, undefined);
  assert.match(reports.at(-1).windowStatus, /창 활성화/);
});

winTest(
  '화면 설명은 창을 바꾸지 않고, 없는 앱과 트레이 앱은 구분해서 캡처 전에 중단한다',
  async (t) => {
    openWindow(t);
    const { start, reports, capture, create } = setup(t, answer('현재 화면이야.'));
    start('describe', namedApp);
    await flush();
    assert.equal(windows.find.mock.callCount(), 0);
    for (const running of [true, false]) {
      windows.find.mock.mockImplementationOnce(() => ({ running, windows: [] }));
      start('navigate', namedApp);
      await flush();
      assert.equal(reports.at(-1).status, 'failed');
      assert.match(reports.at(-1).error, running ? /트레이/ : /찾지 못/);
    }
    assert.equal(capture.captureForTask.mock.callCount(), 1);
    assert.equal(create.mock.callCount(), 1);
    assert.equal(windows.activate.mock.callCount(), 0);
  },
);

winTest('여러 창이 있으면 먼저 질문하고 사용자가 앞으로 가져온 창만 이어서 확인한다', async (t) => {
  const target = openWindow(t);
  windows.find.mock.mockImplementation(() => ({
    running: true,
    windows: [target, { ...target, root: 8, foreground: false }],
  }));
  const { start, reports, capture, manager } = setup(t);
  const first = start('navigate', { ...namedApp, windowAction: 'show' });
  await flush();
  assert.equal(reports.at(-1).status, 'clarifying');
  assert.match(reports.at(-1).question, /여러 개/);
  const next = start('navigate', {
    intent: 'clarify',
    answerTo: first.number,
    targetTaskNumber: first.number,
  });
  await flush();
  assert.equal(manager.get(next.id).analysis.windowAction, 'show');
  assert.equal(reports.at(-1).status, 'completed');
  assert.equal(windows.activate.mock.callCount() + capture.captureForTask.mock.callCount(), 0);
});

winTest('다른 모니터에 있거나 캡처 중 다른 프로세스로 바뀐 창은 분석하지 않는다', async (t) => {
  const target = openWindow(t, { onDisplay: false });
  const { start, reports, capture, create } = setup(t);
  start('navigate', namedApp);
  await flush();
  assert.match(reports.at(-1).question, /모니터/);
  assert.equal(capture.captureForTask.mock.callCount(), 0);
  target.onDisplay = true;
  capture.captureForTask.mock.mockImplementationOnce(async () => {
    target.pid++;
    return frame(1);
  });
  start('navigate', namedApp);
  await flush();
  assert.equal(reports.at(-1).status, 'failed');
  assert.equal(create.mock.callCount(), 0);
});

winTest('창 활성화 대기 중 Esc를 누르면 캡처도 입력도 없이 한 번만 취소한다', async (t) => {
  openWindow(t, { foreground: false });
  windows.activate.mock.mockImplementation(() => {});
  const { start, capture, reports, inputs } = setup(t);
  start('navigate', namedApp);
  await flush();
  escape();
  await flush();
  assert.deepEqual(
    reports.map((r) => r.status),
    ['cancelled'],
  );
  assert.equal(inputs.runTaskInput.mock.callCount() + capture.captureForTask.mock.callCount(), 0);
});

winTest('Windows가 전경 전환을 거부하면 한 번만 시도하고 다른 앱을 캡처하지 않는다', async (t) => {
  openWindow(t, { foreground: false });
  windows.activate.mock.mockImplementation(() => {});
  const { start, capture, reports } = setup(t);
  start('navigate', namedApp);
  await t.waitFor(() => assert.equal(reports.at(-1)?.status, 'failed'), { timeout: 3000 });
  assert.match(reports[0].error, /앞으로 가져오지 못/);
  assert.equal(windows.activate.mock.callCount(), 1);
  assert.equal(capture.captureForTask.mock.callCount(), 0);
});

winTest('응답 도중 앱이 뒤로 가면 이전 화면의 좌표를 사용하지 않는다', async (t) => {
  const target = openWindow(t);
  const late = Promise.withResolvers();
  const { start, reports, inputs } = setup(t, late.promise);
  start('navigate', namedApp);
  await flush();
  target.foreground = false;
  late.resolve(navigate('tab'));
  await flush();
  assert.match(reports.at(-1).error, /창이 바뀌어/);
  assert.equal(inputs.prepare.mock.callCount(), 0);
});

test('실행기는 위임을 직접 종료하지 않고 완료, 차단, 승인 거절을 구분해서 반환한다', async (t) => {
  const { screen, session, approvals, capture, inputs } = setup(t, answer('목록이야.'), propose);
  const request = { taskNumber: 1, screenMode: 'describe', goal: '무슨 화면이야?' };
  const progress = [];
  const run = (step) => screen.runStep(step, session.signal, (status) => progress.push(status));
  assert.deepEqual(await run(request), { kind: 'done', result: '목록이야.' });

  capture.captureForTask.mock.mockImplementationOnce(async () => undefined);
  const blocked = await run(request);
  assert.equal(blocked.kind, 'blocked');
  assert.equal(blocked.reason, 'capture');
  assert.deepEqual(blocked.screenSteps, []);

  const pending = run({ ...request, screenMode: 'actions', goal: '버튼 눌러 줘' });
  await flush();
  approvals[0].resolve('decline');
  assert.deepEqual(await pending, { kind: 'denied' });
  assert.deepEqual(progress, ['awaitingApproval']);
  assert.equal(inputs.runTaskInput.mock.callCount(), 0);
  assert.equal(screen.canStart(), true);
});

test('단계 결과가 Task Manager에 도착할 때까지 위임을 유지하고 결과를 한 번만 알린다', async (t) => {
  const { start, screen, manager, reports } = setup(t);
  const step = Promise.withResolvers();
  t.mock.method(screen, 'runStep', () => step.promise);
  const task = start('navigate');
  await flush();
  assert.equal(manager.get(task.id).status, 'running');
  assert.equal(reports.length, 0);
  step.resolve({ kind: 'done', result: '목록을 확인했어.' });
  await flush();
  assert.equal(manager.get(task.id).status, 'completed');
  assert.equal(reports.length, 1);
  assert.equal(reports[0].id, task.id);
  assert.equal(reports[0].liveResult.content, '작업 결과\n목록을 확인했어.');
});

test('Esc 후 늦은 응답은 새 작업의 단축키와 화면 입력을 해제하지 않는다', async (t) => {
  const late = Promise.withResolvers();
  const next = Promise.withResolvers();
  const { start, screen, inputs, reports } = setup(t, late.promise, next.promise);
  const first = start('navigate');
  await flush();
  escape();
  await flush();
  const second = start('navigate');
  await flush();
  const currentEscape = escape;
  assert.equal(typeof currentEscape, 'function');

  late.resolve(navigate('tab'));
  await flush();
  assert.equal(escape, currentEscape);
  assert.equal(screen.busy(), true);
  assert.equal(inputs.cancel.mock.callCount(), 1);
  assert.equal(inputs.runTaskInput.mock.callCount(), 0);
  next.resolve(review('completed', '새 작업을 확인했어.'));
  await flush();
  assert.deepEqual(
    reports.map(({ id, status }) => [id, status]),
    [
      [first.id, 'cancelled'],
      [second.id, 'completed'],
    ],
  );
});

test('실패 직후 다시 봐 달라고 하면 원래 목표로 새 캡처를 분석하고 실패 기록은 보존한다', async (t) => {
  const { start, execute, manager, session, create, inputs, capture, reports } = setup(
    t,
    navigate('tab', '목록 열기', { x: null }),
    review('completed', '자료 목록에서 요청한 내용을 확인했어.'),
  );
  const summary = '전체 목록에서 자료실의 공지 본문을 확인해 줘';
  const first = start('navigate', { summary });
  await flush();
  const failed = manager.get(first.id);
  assert.equal(failed.status, 'failed');
  assert.match(failed.error, /위치/);
  assert.equal(inputs.prepare.mock.callCount(), 0);
  assert.equal(capture.captureForTask.mock.callCount(), 1);

  const next = manager.create('again', '이제 띄웠어. 다시 봐 줘');
  const client = {
    responses: {
      create(body) {
        assert.ok(body.text.format.schema.properties.intent.enum.includes('retry'));
        const { tasks } = JSON.parse(body.input);
        assert.equal(tasks[0].status, 'failed');
        assert.equal(tasks[0].analysis.summary, summary);
        return answer(
          JSON.stringify({
            ...failed.analysis,
            intent: 'retry',
            targetTaskNumber: first.number,
            screenMode: 'actions',
            summary: '다시 확인',
            webSearch: false,
            workingDirectory: null,
          }),
        );
      },
    },
  };
  const retry = await analyzeTask(client, manager, next.id, session.signal);
  assert.equal(retry.status, 'analyzed');
  assert.equal(retry.analysis.screenMode, 'navigate');
  assert.equal(retry.analysis.summary, summary);
  capture.captureForTask.mock.mockImplementationOnce(async () => frame(7));
  assert.equal(execute(retry).sourceTaskNumber, first.number);
  await flush();
  assert.equal(manager.get(first.id), failed);
  assert.equal(capture.captureForTask.mock.callCount(), 2);
  assert.equal(create.mock.calls[1].arguments[0].input[0].content[0].text, summary);
  assert.equal(manager.get(retry.id).status, 'completed');
  assert.match(taskLabel(reports.at(-1)), /위임 #1 재시도.*완료/);
});

test('실패 후 재시도는 이전 관찰을 참고하지만 좌표·키 입력 원문·승인은 넘기지 않는다', async (t) => {
  const text = { type: 'type', text: '이전 입력 본문' };
  const { start, manager, create, approvals, inputs, reports } = setup(
    t,
    navigate('list_item', '알림 열기', { matched: true, fact: '열기 전 새 알림 두 건' }),
    { ...propose, output: [{ ...propose.output[0], actions: [text] }] },
    navigate('scroll', '본문 확인', { scrollY: 0 }),
    navigate('confirm_click', '다음 내용 펼치기'),
    review('completed', '처음 확인한 두 건의 내용을 읽었어.', true),
  );
  inputs.prepare.mock.mockImplementationOnce(
    async () => ({
      id: 2,
      windows: ['알림'],
      defaultWindowIndex: 0,
      keyboard: '텍스트 입력',
    }),
    1,
  );
  const first = start('actions', { summary: '새 알림을 찾아 줘' });
  await flush();
  assert.equal(approvals[0].request.actions[0].type, 'type');
  approvals[0].resolve({ kind: 'keyboard', windowIndex: 0 });
  await flush();
  const failed = manager.get(first.id);
  assert.equal(failed.status, 'failed');
  assert.match(failed.error, /스크롤/);
  assert.doesNotMatch(JSON.stringify(failed.screenSteps), /이전 입력 본문|windowIndex|"x":/);
  const retry = start('actions', { intent: 'retry', targetTaskNumber: first.number });
  await flush();
  const input = JSON.stringify(create.mock.calls[3].arguments[0].input);
  assert.match(input, /열기 전 새 알림 두 건/);
  assert.doesNotMatch(input, /이전 입력 본문|windowIndex|\\"x\\":/);
  assert.equal(input.match(/image\/png/g).length, 1);
  assert.equal(approvals.length, 2);
  assert.match(approvals[1].request.reason, /1\/5단계/);
  assert.equal(inputs.runTaskInput.mock.callCount(), 2);
  approvals[1].resolve({ kind: 'pointer' });
  await flush();
  assert.equal(manager.get(retry.id).status, 'completed');
  assert.doesNotMatch(JSON.stringify(reports), /screenSteps|이전 입력 본문/);
});

test('화면 질문은 승인이나 입력 없이 한 번 분석해 텍스트만 돌려준다', async (t) => {
  const { start, create, capture, inputs, reports, approvals } = setup(t, answer('문서 편집기야.'));
  const task = start('describe');
  assert.equal(task.status, 'running');
  assert.equal(task.selectedExecutor, 'computerUse');
  await flush();
  assert.equal(capture.captureForTask.mock.calls[0].arguments[1], false);
  assert.equal(create.mock.callCount(), 1);
  assert.equal(create.mock.calls[0].arguments[0].tools, undefined);
  assert.equal(inputs.prepare.mock.callCount() + approvals.length, 0);
  assert.equal(reports[0].liveResult.content, '작업 결과\n문서 편집기야.');
  assert.doesNotMatch(JSON.stringify(reports), /rgba|base64|frame/);
});

test('카카오톡 목록에서 선택 후 방 열기는 더블 클릭 한 번으로 이어가고 새 화면에서 완료를 확인한다', async (t) => {
  const { start, inputs, create, approvals, reports } = setup(
    t,
    navigate('list_item'),
    navigate('open_row'),
    review('completed', '대화 내용이 보여.'),
  );
  start('navigate');
  await flush();
  assert.equal(approvals.length, 0);
  assert.equal(inputs.runTaskInput.mock.callCount(), 2);
  assert.ok(inputs.runTaskInput.mock.calls.every(({ arguments: args }) => args[4] === true));
  assert.deepEqual(
    inputs.prepare.mock.calls.map(({ arguments: args }) => args[2][0].type),
    ['click', 'double_click'],
  );
  const last = create.mock.calls[2].arguments[0];
  assert.equal(last.text.format.name, 'screen_navigation');
  assert.match(JSON.stringify(last.input), /click.*double_click/);
  assert.equal(JSON.stringify(last.input).match(/image\/png/g).length, 1);
  assert.deepEqual(
    reports.map((r) => r.status),
    ['completed'],
  );
  assert.equal(escape, undefined);
});

test('같은 위치의 단일 클릭 반복, 더블 클릭 반복과 단일 클릭으로의 역행을 모두 차단한다', async (t) => {
  for (const [first, second] of [
    ['tab', 'tab'],
    ['open_row', 'open_row'],
    ['open_row', 'list_item'],
  ]) {
    const { start, reports, inputs } = setup(t, navigate(first), navigate(second));
    start('navigate');
    await flush();
    assert.equal(inputs.runTaskInput.mock.callCount(), 1);
    assert.match(reports.at(-1).error, /같은 위치/);
  }
});

test('잘못된 탐색 결과나 안전 확인 요청이 오면 좌표를 실행하지 않는다', async (t) => {
  for (const response of [
    navigate('type'),
    navigate('tab', '잘못된 좌표', { x: 2 }),
    navigate('tab', '잘못된 관찰', { matched: '확인' }),
    { ...propose, output: [{ ...propose.output[0], pending_safety_checks: [{ id: 'check' }] }] },
  ]) {
    const { start, reports, inputs } = setup(t, response);
    start('navigate');
    await flush();
    assert.equal(inputs.prepare.mock.callCount(), 0);
    assert.equal(reports.at(-1).status, 'failed');
  }
});

test('이미 대화가 열려 있으면 조작하지 않고 완료한다', async (t) => {
  const { start, inputs, reports } = setup(t, review('completed', '대화가 열려 있어.'));
  start('navigate');
  await flush();
  assert.equal(inputs.prepare.mock.callCount(), 0);
  assert.equal(reports.at(-1).status, 'completed');
});

test('처음 본 수량으로 답할 수 있으면 항목을 열어 상태를 바꾸지 않는다', async (t) => {
  const { start, create, reports, inputs, approvals } = setup(
    t,
    review('completed', '새 알림이 두 개 있어.', true),
  );
  start('navigate', { summary: '새로 온 알림이 몇 개야?' });
  await flush();
  assert.equal(create.mock.callCount(), 1);
  assert.equal(inputs.prepare.mock.callCount() + approvals.length, 0);
  assert.match(reports.at(-1).liveResult.content, /두 개/);
});

test('조작 전 확인한 사실은 최신 화면 한 장과 함께 이어지고 다른 위임으로 넘어가지 않는다', async (t) => {
  const fact = '받은 편지함에 안 읽은 회의 안내 2건';
  const { start, create, inputs, reports, approvals } = setup(
    t,
    navigate('open_row', '회의 안내 열기', { windowTitle: 'Mail', fact, matched: true }),
    navigate('scroll', '본문 아래쪽 확인', { fact: '본문이 열려 배지 사라짐' }),
    review('completed', '처음 2건이 있었고, 회의는 오후 3시야.', true),
    review('completed', '목록이 보여.'),
  );
  inputs.prepare.mock.mockImplementation(async () => ({ id: 1, title: '받은 편지함 - MAIL' }));
  start('navigate', { summary: '동료가 보내준 메일 중 안 읽은 회의 안내가 있다면 읽어 줘' });
  await flush();
  assert.equal(approvals.length, 0);
  assert.equal(inputs.runTaskInput.mock.callCount(), 2);
  const last = create.mock.calls[2].arguments[0];
  assert.equal(last.tools, undefined);
  assert.equal(last.text.format.name, 'screen_navigation');
  const input = JSON.stringify(last.input);
  assert.match(input, /회의 안내 2건.*double_click.*배지 사라짐.*scroll/);
  assert.equal(input.match(/image\/png/g).length, 1);
  assert.match(reports.at(-1).liveResult.content, /처음 2건.*오후 3시/);
  assert.doesNotMatch(JSON.stringify(reports), /받은 편지함에|image\/png/);
  start('navigate');
  await flush();
  assert.doesNotMatch(
    JSON.stringify(create.mock.calls[3].arguments[0].input),
    /회의 안내|double_click/,
  );
});

test('처음에 찾은 항목과 최종 부재 판정이 충돌하면 없다고 단정하지 않는다', async (t) => {
  const { start, reports } = setup(
    t,
    navigate('list_item', '검토함 펼치기', { fact: '검토 대기 3건', matched: true }),
    review('completed', '검토할 게 없어.', false),
  );
  start('navigate', { summary: '검토 대기 항목이 있으면 열고 읽어 줘' });
  await flush();
  assert.equal(reports.at(-1).status, 'failed');
  assert.match(reports.at(-1).error, /검토 대기 3건/);
  assert.doesNotMatch(reports.at(-1).error, /검토할 게 없어/);
});

winTest(
  '새 창을 열고 검색할 때 같은 위임에서 새 창으로 대상을 바꾸고 최종 결과까지 확인한다',
  async (t) => {
    const browser = openWindow(t);
    const next = { ...browser, root: 8 };
    const query = '이세계 아이돌';
    const summary = `크롬 새 창을 열어 ${query} 검색 결과를 보여 줘`;
    const actions = [
      { type: 'keypress', keys: ['CTRL', 'N'] },
      { type: 'type', text: query },
      { type: 'keypress', keys: ['ENTER'] },
    ];
    const { start, inputs, create, reports, approvals } = setup(
      t,
      ...actions.map((action) => ({
        ...propose,
        output: [{ ...propose.output[0], actions: [action] }],
      })),
      review('completed', '검색 결과가 표시됐어.'),
    );
    inputs.prepare.mock.mockImplementation(async (id, _png, [action]) => ({
      id,
      windows: ['브라우저'],
      defaultWindowIndex: 0,
      keyboard: action.type === 'type' ? '텍스트 입력' : action.keys.join('+'),
    }));
    const task = start('actions', { targetApp: '크롬', targetAppName: 'Google Chrome', summary });
    await flush();
    for (let i = 0; i < actions.length; i++) {
      assert.equal(approvals[i].request.taskNumber, task.number);
      assert.equal(inputs.runTaskInput.mock.callCount(), i);
      if (i === 0) {
        windows.foreground = () => next.root;
        windows.inspect.mock.mockImplementation((handle) =>
          handle === next.root ? next : browser,
        );
      }
      approvals[i].resolve({ kind: 'keyboard', windowIndex: 0 });
      await flush();
    }
    assert.deepEqual(
      inputs.prepare.mock.calls.map((call) => call.arguments[5].root),
      [7, 8, 8],
    );
    assert.equal(create.mock.callCount(), 4);
    assert.ok(
      create.mock.calls.every((call) => JSON.stringify(call.arguments[0].input).includes(summary)),
    );
    assert.ok(reports.every((report) => report.id === task.id));
    assert.equal(reports.at(-1).status, 'completed');
    assert.equal(reports.at(-1).result, '검색 결과가 표시됐어.');
  },
);

test('키 입력 승인 후 같은 작업의 탐색은 자동으로 이어가고 제출은 다시 묻는다', async (t) => {
  const keyboard = { type: 'keypress', keys: ['CTRL', 'F'] };
  const { start, inputs, approvals, reports, create } = setup(
    t,
    { ...propose, output: [{ ...propose.output[0], actions: [keyboard] }] },
    navigate('scroll'),
    navigate('confirm_click', '제출'),
  );
  inputs.prepare.mock.mockImplementationOnce(async () => ({
    id: 1,
    windows: ['작업 창', '목록'],
    defaultWindowIndex: 1,
    keyboard: 'Ctrl + F',
  }));
  start('actions', { summary: '목록 안에서 찾기 단축키를 누르고 아래로 이동해 제출해 줘' });
  await flush();
  assert.equal(approvals[0].request.input.defaultWindowIndex, 1);
  assert.match(approvals[0].request.reason, /1\/5단계.*키보드/);
  approvals[0].resolve({ kind: 'keyboard', windowIndex: 1 });
  await flush();
  assert.deepEqual(
    inputs.runTaskInput.mock.calls.map(({ arguments: args }) => [args[1], args[2], args[4]]),
    [
      ['keyboard', 1, false],
      ['pointer', undefined, true],
    ],
  );
  assert.equal(approvals.length, 2);
  assert.match(approvals[1].request.reason, /3\/5단계/);
  assert.equal(create.mock.calls[1].arguments[0].text.format.name, 'screen_navigation');
  assert.match(JSON.stringify(create.mock.calls[2].arguments[0].input), /CTRL.*scroll/);
  approvals[1].resolve('decline');
  await flush();
  assert.equal(reports.at(-1).status, 'cancelled');
});

test('일반 조작으로 분류된 작업도 읽기 전용 이동은 5단계에서 중단한다', async (t) => {
  const { start, approvals, inputs, reports, create } = setup(
    t,
    ...Array(6).fill(navigate('scroll')),
  );
  start('actions', { summary: '새 항목을 확인해 줘' });
  await flush();
  assert.equal(approvals.length, 0);
  assert.equal(inputs.runTaskInput.mock.callCount(), 5);
  assert.equal(create.mock.callCount(), 6);
  assert.match(reports.at(-1).error, /5단계/);
});

test('자동 탐색 5회 후 화면은 확인하되 여섯 번째 입력은 보내지 않는다', async (t) => {
  const { start, create, inputs, reports } = setup(t, ...Array(6).fill(navigate('scroll')));
  start('navigate');
  await flush();
  assert.equal(inputs.runTaskInput.mock.callCount(), 5);
  assert.equal(inputs.prepare.mock.callCount(), 5);
  assert.equal(create.mock.callCount(), 6);
  assert.match(reports.at(-1).error, /5단계/);
});

test('추가 확인이 필요한 클릭, 위험한 문구, 창을 확인할 수 없는 행은 자동 실행하지 않는다', async (t) => {
  for (const response of [
    navigate('confirm_click'),
    navigate('menu', '삭제 버튼'),
    navigate('open_row'),
    navigate('open_row', '대상 열기', { windowTitle: null }),
  ]) {
    const { start, approvals, inputs, reports } = setup(t, response);
    inputs.prepare.mock.mockImplementationOnce(async () => ({ id: 1, title: '다른 창' }));
    start('navigate');
    await flush();
    assert.equal(approvals[0].request.kind, 'computerUse');
    assert.equal(inputs.runTaskInput.mock.callCount(), 0);
    approvals[0].resolve('decline');
    await flush();
    assert.equal(reports.at(-1).status, 'cancelled');
  }
});

test('변경 요청에서 탐색으로 잘못 제안한 클릭은 확인 없이 실행하지 않는다', async (t) => {
  const { start, approvals, inputs } = setup(t, navigate('list_item', '항목 선택'));
  start('navigate', { summary: '선택한 파일을 삭제해 줘' });
  await flush();
  assert.equal(inputs.runTaskInput.mock.callCount(), 0);
  assert.match(approvals[0].request.reason, /변경/);
  approvals[0].resolve('decline');
  await flush();
});

test('전송 목표가 탐색으로 잘못 분류돼도 기존 Computer Use 도구와 승인을 사용한다', async (t) => {
  const { start, approvals, create, inputs, reports } = setup(
    t,
    propose,
    review('completed', '전송됐어.'),
  );
  start('navigate', { summary: '메시지를 보내 줘' });
  await flush();
  assert.deepEqual(create.mock.calls[0].arguments[0].tools, [{ type: 'computer' }]);
  assert.equal(reports[0].status, 'awaitingApproval');
  assert.equal(inputs.runTaskInput.mock.callCount(), 0);
  approvals[0].resolve({ kind: 'pointer' });
  await flush();
  assert.equal(inputs.runTaskInput.mock.calls[0].arguments[4], false);
  assert.equal(reports.at(-1).status, 'completed');
});

test('Esc 등록 실패 시 승인으로 전환하고 다른 단축키를 해제하지 않는다', async (t) => {
  const { start, inputs, approvals } = setup(t, navigate('tab'));
  t.mock.method(hotkey, 'register', () => false);
  const unregister = t.mock.method(hotkey, 'unregister');
  start('navigate');
  await flush();
  assert.equal(inputs.runTaskInput.mock.callCount(), 0);
  approvals[0].resolve('cancel');
  await flush();
  assert.equal(unregister.mock.callCount(), 0);
});

test('Esc 및 연결 종료 뒤 도착한 분석 결과는 실행하지 않는다', async (t) => {
  for (const stop of ['esc', 'disconnect']) {
    const late = Promise.withResolvers();
    const { start, session, reports, approvals, inputs } = setup(t, late.promise);
    start('navigate');
    await flush();
    if (stop === 'esc') escape();
    else session.abort();
    late.resolve(navigate('tab'));
    await flush();
    assert.equal(inputs.runTaskInput.mock.callCount() + approvals.length, 0);
    assert.equal(reports.at(-1).status, 'cancelled');
  }
});

test('수동 승인 요청은 실제로 보낼 동작만 보여 주고, 정정하면 이전 승인과 결과를 폐기한다', async (t) => {
  const text = { type: 'type', text: '테스트' };
  const { start, inputs, approvals, manager, reports } = setup(
    t,
    {
      ...propose,
      output: [
        { ...propose.output[0], actions: [click, text, { type: 'keypress', keys: ['ENTER'] }] },
      ],
    },
    answer('설명이야.'),
  );
  inputs.prepare.mock.mockImplementationOnce(async () => ({
    id: 1,
    title: '테스트 창',
    keyboard: '텍스트 입력',
  }));
  const old = start();
  await flush();
  assert.deepEqual(approvals[0].request.actions, [click, text]);
  const current = start('describe', { intent: 'correct', targetTaskNumber: old.number });
  approvals[0].resolve({ kind: 'keyboard' });
  await flush();
  assert.equal(approvals[0].signal.aborted, true);
  assert.equal(manager.get(old.id).status, 'cancelled');
  assert.equal(inputs.runTaskInput.mock.callCount(), 0);
  assert.equal(manager.get(current.id).status, 'completed');
  assert.deepEqual(
    reports.map(({ id, status }) => [id, status]),
    [
      [old.id, 'awaitingApproval'],
      [current.id, 'completed'],
    ],
  );
});

test('확인 실패는 완료로 알리지 않고 경로나 재시도를 막는다', async (t) => {
  const { start, reports, create, inputs } = setup(
    t,
    navigate('tab'),
    review('uncertain', 'C:/private/token.txt'),
  );
  start('navigate');
  await flush();
  assert.equal(reports.at(-1).status, 'failed');
  assert.doesNotMatch(reports.at(-1).error, /private/);
  assert.equal(inputs.runTaskInput.mock.callCount(), 1);
  assert.equal(create.mock.callCount(), 2);
});

test('미리보기나 캡처 오류는 전송 전에 중단하고, 재캡처 실패 시 입력을 반복하지 않는다', async (t) => {
  const { start, reports, create, capture, inputs } = setup(t, navigate('tab'));
  capture.busy = () => true;
  const busy = start();
  assert.equal(busy.status, 'failed');
  assert.equal(busy.selectedExecutor, 'computerUse');
  assert.match(busy.error, /진행 중인 화면 작업/);
  assert.equal(reports.length, 0);
  capture.busy = () => false;
  capture.captureForTask.mock.mockImplementationOnce(async () => undefined);
  start();
  await flush();
  assert.equal(reports.at(-1).status, 'failed');
  assert.equal(create.mock.callCount(), 0);
  inputs.runTaskInput.mock.mockImplementationOnce(async () => ({
    message: '클릭 전송',
    frame: null,
  }));
  start('navigate');
  await flush();
  assert.equal(reports.at(-1).status, 'failed');
  assert.match(reports.at(-1).error, /클릭 전송/);
  assert.equal(create.mock.callCount(), 1);
});
