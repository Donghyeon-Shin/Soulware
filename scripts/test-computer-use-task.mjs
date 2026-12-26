import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import { taskLabel } from '../app/lib/status/taskLabels.ts';
import { setAlwaysAllow } from '../src/approval/settings.ts';
import { analyzeTask } from '../src/task/analyze.ts';
import { createTaskManager } from '../src/task/index.ts';
import { createAppLauncher } from '../src/task/appLauncher.ts';
import { createAppLookup } from '../src/task/appLookup.ts';
import { matchesAppName } from '../src/task/appName.ts';
import { startOrchestrator } from '../src/task/orchestrator.ts';
import { createScreenPlanner } from '../src/task/screenPlanner.ts';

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
  const planner = createScreenPlanner({ responses: { create } });
  const screen = setupComputerUse(planner, capture, inputs, ask, () => false);
  const launch = t.mock.fn(async () => ({ status: 'failed' }));
  const lookup = t.mock.fn(async () => ({
    status: 'completed',
    commandSucceeded: true,
    text: JSON.stringify({ pid: null, executable: null }),
  }));
  const approve = t.mock.fn(async () => 'decline');
  const prepareLaunch = createAppLauncher('test', launch, approve);
  function execute(task) {
    return startOrchestrator(manager, task, {
      computerUse: screen,
      prepareApp,
      prepareLaunch,
      prepareLookup: createAppLookup('test', lookup),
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
    lookup,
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
    closeApp: t.mock.fn(async () => 'closed'),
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

for (const running of [true, false]) {
  winTest(
    `원문과 대조한 앱 이름으로 ${running ? '기존 창을 확인' : 'Codex 실행 후 창을 확인'}하고 메시지 전송 승인을 기다린다`,
    async (t) => {
      if (running) openWindow(t);
      const { manager, session, execute, approve, launch, approvals, inputs, reports } = running
        ? setup(t, propose)
        : launchScenario(t, propose);
      if (!running) approve.mock.mockImplementationOnce(async () => 'accept');
      const summary = '카카오톡에서 소울한테 안녕이라고 보내 줘';
      const task = manager.create('message', summary);
      const plan = {
        intent: 'new',
        executor: 'computerUse',
        screenMode: 'actions',
        summary,
        targetApp: '카톡',
        targetAppName: 'KakaoTalk',
        windowAction: 'prepare',
        windowMove: null,
        webSearch: false,
        workingDirectory: null,
        targetTaskNumber: null,
        answerTo: null,
        question: null,
        capabilityAnswer: null,
      };
      const client = { responses: { create: async () => answer(JSON.stringify(plan)) } };
      const lookupApp = t.mock.fn(async () => ({ product: 'KakaoTalk', aliases: ['카카오톡'] }));
      const source = await analyzeTask(
        client,
        manager,
        task.id,
        session.signal,
        undefined,
        lookupApp,
      );
      assert.deepEqual(lookupApp.mock.calls[0].arguments[0], ['카톡', 'KakaoTalk']);
      assert.equal(source.analysis.targetApp, '카카오톡');
      execute(source);
      await t.waitFor(() => assert.equal(approvals.length, 1));
      assert.deepEqual(windows.find.mock.calls[0].arguments[0], ['카카오톡', 'KakaoTalk']);
      assert.equal(launch.mock.callCount(), running ? 0 : 1);
      if (!running) {
        const instruction = launch.mock.calls[0].arguments[1].instruction;
        assert.match(instruction, /카카오톡.*KakaoTalk/);
        assert.doesNotMatch(instruction, /소울|안녕/);
        assert.match(reports.at(-1).windowStatus, /실행 후 전경 창 확인/);
      }
      assert.equal(inputs.prepare.mock.calls[0].arguments[4].goal, summary);
      assert.equal(approvals[0].request.kind, 'computerUse');
      approvals[0].resolve('decline');
      await flush();
      assert.equal(manager.get(task.id).status, 'cancelled');
      assert.equal(inputs.runTaskInput.mock.callCount(), 0);
    },
  );
}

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

const game = {
  targetApp: '슬더슬 투',
  targetAppName: 'Slay the Spire 2',
  summary: '지금 게임에서 카드를 골라 한 장 사용해 줘',
};
const gameProcess = { pid: 70, executable: 'SlayTheSpire2.exe' };
const foundGame = {
  status: 'completed',
  commandSucceeded: true,
  text: JSON.stringify(gameProcess),
};

const closeGame = {
  targetApp: '슬더스',
  targetAppName: 'Slay the Spire 2',
  summary: '슬더스 종료해 줘',
  windowAction: 'close',
};

winTest(
  '세션 중 확인한 앱의 판본을 생략해도 창을 다시 검증하고 승인 후 정상 종료한다',
  async (t) => {
    const target = openWindow(t);
    windows.find.mock.mockImplementation((names) => {
      const running = matchesAppName('SlayTheSpire2', names);
      return { windows: running ? [target] : [], running };
    });
    const { start, lookup, launch, create, capture, approvals, reports } = setup(t);
    start('navigate', { ...game, windowAction: 'show' });
    await flush();
    target.pid = 98;
    start('actions', closeGame);
    await flush();
    assert.deepEqual(approvals[0].request, {
      kind: 'closeApp',
      taskNumber: 2,
      appName: 'Slay the Spire 2',
    });
    assert.equal(windows.closeApp.mock.callCount(), 0);
    approvals[0].resolve('accept');
    await t.waitFor(() => assert.equal(reports.at(-1).status, 'completed'));
    assert.equal(windows.closeApp.mock.callCount(), 1);
    assert.equal(windows.closeApp.mock.calls[0].arguments[0].pid, 98);
    assert.match(reports.at(-1).result, /종료를 확인/);
    assert.equal(lookup.mock.callCount() + launch.mock.callCount(), 0);
    assert.equal(capture.captureForTask.mock.callCount() + create.mock.callCount(), 0);
  },
);

winTest(
  '새 세션의 판본 없는 이름은 Codex 조회에만 정식명을 힌트로 주고 종료 거절을 지킨다',
  async (t) => {
    const target = openWindow(t);
    windows.find.mock.mockImplementationOnce(() => ({ running: false, windows: [] }));
    const { start, lookup, launch, approvals, reports } = setup(t);
    lookup.mock.mockImplementationOnce(async () => foundGame);
    start('actions', closeGame);
    await flush();
    assert.deepEqual(windows.find.mock.calls[0].arguments[0], ['슬더스']);
    assert.match(lookup.mock.calls[0].arguments[1].instruction, /Slay the Spire 2/);
    assert.equal(windows.find.mock.calls[1].arguments[0].pid, target.pid);
    approvals[0].resolve('decline');
    await flush();
    assert.equal(reports.at(-1).status, 'cancelled');
    assert.equal(windows.closeApp.mock.callCount() + launch.mock.callCount(), 0);
  },
);

winTest(
  '항상 허용이어도 종료 요청은 한 번만 보내고 프로세스가 남거나 창이 바뀌면 성공으로 알리지 않는다',
  async (t) => {
    setAlwaysAllow(true);
    t.after(() => setAlwaysAllow(false));
    openWindow(t);
    const { start, approvals, reports, capture } = setup(t);
    for (const [status, message] of [
      ['pending', /저장/],
      ['changed', /바뀌어/],
      ['unknown', /확인하지 못/],
    ]) {
      windows.closeApp.mock.mockImplementationOnce(async () => status);
      start('actions', { ...namedApp, windowAction: 'close' });
      await flush();
      assert.equal(reports.at(-1).status, 'failed');
      assert.match(reports.at(-1).error, message);
    }
    assert.equal(approvals.length + capture.captureForTask.mock.callCount(), 0);
    assert.equal(windows.closeApp.mock.callCount(), 3);
  },
);

winTest('여러 판본을 사용한 뒤 버전을 생략하면 종료 전 되묻는다', async (t) => {
  openWindow(t);
  const { start, lookup, reports } = setup(t);
  for (const version of [2, 3]) {
    start('navigate', {
      targetApp: '슬더스 ' + version,
      targetAppName: 'Slay the Spire ' + version,
      windowAction: 'show',
    });
    await flush();
  }
  const result = start('actions', closeGame);
  assert.equal(result.status, 'clarifying');
  assert.match(result.question, /버전/);
  assert.equal(reports.at(-1).status, 'completed');
  assert.equal(lookup.mock.callCount() + windows.closeApp.mock.callCount(), 0);
});

winTest('말로 한 판본이 맞으면 Codex를 거치지 않고 실행 파일명으로 바로 찾는다', async (t) => {
  const target = openWindow(t);
  windows.find.mock.mockImplementation((names) => {
    const running = matchesAppName('SlayTheSpire2', names);
    return { windows: running ? [target] : [], running };
  });
  const { start, lookup, launch, create, approvals } = setup(t, propose);
  start('actions', game);
  await flush();
  assert.equal(lookup.mock.callCount() + launch.mock.callCount(), 0);
  assert.equal(create.mock.callCount(), 1);
  approvals[0].resolve('decline');
  await flush();
});

winTest(
  '재시도에서 이름이 안 맞으면 Codex로 찾은 프로세스를 검증하고 같은 위임에서 조작한다',
  async (t) => {
    const target = openWindow(t);
    windows.find.mock.mockImplementation((query) => {
      const running = query.pid === target.pid && query.executable === gameProcess.executable;
      return { windows: running ? [target] : [], running };
    });
    const { start, lookup, launch, reports, create, capture, inputs, approvals } = setup(
      t,
      propose,
      review('completed', '카드를 한 장 사용했어.'),
    );
    const first = start('actions', { ...game, targetAppName: '슬레이 더 스파이어 2' });
    await flush();
    assert.match(reports.at(-1).error, /Codex.*찾지 못/);
    assert.equal(capture.captureForTask.mock.callCount(), 0);
    lookup.mock.mockImplementationOnce(async () => foundGame);
    const retry = start('actions', { intent: 'retry', targetTaskNumber: first.number });
    await flush();
    assert.equal(lookup.mock.callCount(), 2);
    const request = lookup.mock.calls[1].arguments[1];
    assert.match(request.instruction, /슬더슬 투/);
    assert.doesNotMatch(request.instruction, /카드를/);
    assert.deepEqual(request.outputSchema.required, ['pid', 'executable']);
    assert.deepEqual(windows.find.mock.calls.at(-1).arguments[0], gameProcess);
    assert.equal(launch.mock.callCount(), 0);
    assert.equal(capture.captureForTask.mock.callCount(), 1);
    assert.equal(create.mock.calls[0].arguments[0].input[0].content[0].text, game.summary);
    assert.equal(inputs.prepare.mock.calls[0].arguments[5].root, target.root);
    assert.equal(inputs.runTaskInput.mock.callCount(), 0);
    approvals[0].resolve({ kind: 'pointer' });
    await flush();
    assert.equal(inputs.runTaskInput.mock.callCount(), 1);
    assert.equal(reports.at(-1).id, retry.id);
    assert.equal(reports.at(-1).status, 'completed');
    assert.match(reports.at(-1).windowStatus, /Codex.*전경 창/);
    assert.equal(reports.at(-1).screenProgress.inputs, 1);
    assert.doesNotMatch(JSON.stringify(reports), /"pid"|SlayTheSpire2.exe/);
  },
);

winTest('Codex가 찾았더라도 프로세스나 모니터가 다르면 화면을 보내지 않는다', async (t) => {
  const target = openWindow(t, { onDisplay: false });
  windows.find.mock.mockImplementation((query) => ({
    windows: query.pid === target.pid ? [target] : [],
    running: query.pid === target.pid,
  }));
  const { start, lookup, capture, reports, create } = setup(t);
  lookup.mock.mockImplementationOnce(async () => ({
    ...foundGame,
    text: JSON.stringify({ ...gameProcess, pid: 71 }),
  }));
  start('actions', game);
  await flush();
  assert.match(reports.at(-1).error, /Windows/);
  lookup.mock.mockImplementationOnce(async () => foundGame);
  start('actions', game);
  await flush();
  assert.match(reports.at(-1).question, /모니터/);
  assert.equal(capture.captureForTask.mock.callCount() + create.mock.callCount(), 0);
});

winTest('Codex로 이름을 찾는 중 Esc를 누르면 늦게 찾은 앱도 활성화하지 않는다', async (t) => {
  openWindow(t, { foreground: false });
  windows.find.mock.mockImplementationOnce(() => ({ windows: [], running: false }));
  const { start, lookup, reports, capture } = setup(t);
  const pending = Promise.withResolvers();
  lookup.mock.mockImplementationOnce(() => pending.promise);
  start('actions', game);
  await flush();
  assert.match(reports.at(-1).windowStatus, /Codex.*앱 조회/);
  escape();
  pending.resolve(foundGame);
  await flush();
  assert.equal(lookup.mock.calls[0].arguments[2].aborted, true);
  assert.equal(reports.at(-1).status, 'cancelled');
  assert.equal(windows.find.mock.callCount(), 1);
  assert.equal(windows.activate.mock.callCount() + capture.captureForTask.mock.callCount(), 0);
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
  assert.match(approvals[1].request.reason, /1단계/);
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

test('Astra가 추천과 후속 조작, 실행 결과를 화면마다 한 번씩 판단하고 다른 작업과 구분한다', async (t) => {
  const recommendation = '반격 피해를 피하려면 방어부터 써.';
  const { start, manager, create, inputs, approvals } = setup(
    t,
    answer(recommendation),
    propose,
    review('completed', '상대 턴으로 넘어갔어.'),
    review('completed', '자료 목록이 보여.'),
  );
  const first = start('describe', { summary: '어떤 카드를 먼저 쓰면 좋을까?' });
  await flush();
  assert.equal(manager.get(first.id).result, recommendation);
  assert.equal(inputs.prepare.mock.callCount() + approvals.length, 0);

  const goal = '앞서 추천한 순서로 이번 턴을 마무리해 줘';
  const next = start('actions', {
    intent: 'followUp',
    targetTaskNumber: first.number,
    summary: goal,
  });
  await flush();
  assert.equal(manager.get(next.id).status, 'awaitingApproval');
  assert.equal(inputs.runTaskInput.mock.callCount(), 0);
  approvals[0].resolve({ kind: 'pointer' });
  await flush();
  assert.equal(manager.get(next.id).status, 'completed');
  assert.equal(manager.get(next.id).result, '상대 턴으로 넘어갔어.');
  assert.equal(inputs.runTaskInput.mock.callCount(), 1);

  start('navigate', { summary: '자료 목록 열어 줘' });
  await flush();
  const requests = create.mock.calls.map((call) => call.arguments[0]);
  assert.equal(requests.length, 4);
  for (const body of requests) {
    assert.equal(body.model, 'gpt-6.3-astra');
    assert.equal(body.reasoning.effort, 'high');
    assert.equal(JSON.stringify(body.input).match(/image\/png/g)?.length, 1);
    assert.ok(!body.instructions.includes(recommendation));
  }
  assert.equal(requests[0].tools, undefined);
  assert.equal(requests[3].tools, undefined);
  for (const body of [requests[1], requests[2]]) {
    const input = JSON.stringify(body.input);
    assert.ok(input.includes(recommendation));
    assert.ok(input.includes(goal));
  }
  assert.match(JSON.stringify(requests[2].input), /click/);
  assert.doesNotMatch(JSON.stringify(requests[3].input), /반격 피해|이번 턴|상대 턴/);
});

test('후속 화면 판단에 개인 경로나 API 키를 포함한 이전 답변을 넘기지 않는다', async (t) => {
  for (const privateText of [String.raw`C:\Users\Example\secret.txt`, 'sk-' + 'a'.repeat(32)]) {
    const { start, create } = setup(
      t,
      answer('비공개 결과 예시 ' + privateText),
      answer('새 화면'),
    );
    const first = start('describe');
    await flush();
    start('describe', { intent: 'followUp', targetTaskNumber: first.number });
    await flush();
    assert.equal(create.mock.callCount(), 2);
    assert.doesNotMatch(
      JSON.stringify(create.mock.calls[1].arguments[0]),
      /비공개 결과 예시|secret\.txt|sk-a{32}/,
    );
  }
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
    reports.map((r) => [r.status, r.screenProgress.inputs]),
    [
      ['running', 1],
      ['running', 2],
      ['completed', 2],
    ],
  );
  assert.match(taskLabel(reports[1]), /2단계 입력 후 화면 확인 중/);
  assert.equal(reports.at(-1).screenProgress.model, 'gpt-6.3-astra');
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

test('입력 후 판단 형식만 틀리면 같은 화면으로 한 번 다시 판단하고 직전 입력은 반복하지 않는다', async (t) => {
  const { start, inputs, capture, create, reports } = setup(
    t,
    navigate('tab'),
    answer('형식 오류 원문'),
    review('completed', '목표 탭이 열렸어.'),
  );
  start('navigate');
  await flush();
  assert.equal(inputs.runTaskInput.mock.callCount(), 1);
  assert.equal(capture.captureForTask.mock.callCount(), 1);
  assert.equal(create.mock.callCount(), 3);
  const [, first, repair] = create.mock.calls.map((call) => call.arguments[0]);
  assert.deepEqual(repair.input.slice(0, -1), first.input);
  assert.doesNotMatch(JSON.stringify(repair.input), /형식 오류 원문/);
  assert.equal(reports.at(-1).status, 'completed');
  assert.equal(reports.at(-1).screenProgress.inputs, 1);
});

test('재판단 실패와 안전 확인, 거절, 좌표 오류는 입력하지 않고 실패한 단계를 알려 준다', async (t) => {
  for (const [responses, reason] of [
    [[answer(''), answer('형식 오류 원문')], /JSON/],
    [[navigate('tab', '잘못된 좌표', { x: 4 })], /화면 범위/],
    [
      [
        {
          ...propose,
          output: [{ ...propose.output[0], pending_safety_checks: [{ id: 'check' }] }],
        },
      ],
      /안전 확인/,
    ],
    [
      [
        {
          status: 'completed',
          output: [{ type: 'message', content: [{ type: 'refusal', refusal: '거절 원문' }] }],
        },
      ],
      /거절/,
    ],
    [[{ status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } }], /길이 제한/],
  ]) {
    const { start, inputs, create, reports, approvals } = setup(t, ...responses);
    start('actions');
    await flush();
    assert.equal(create.mock.callCount(), responses.length);
    assert.equal(inputs.runTaskInput.mock.callCount() + approvals.length, 0);
    const final = reports.at(-1);
    assert.equal(final.status, 'failed');
    assert.match(final.error, /Astra 화면 판단.*첫 입력 전/);
    assert.match(final.error, reason);
    assert.doesNotMatch(JSON.stringify(final), /오류 원문|거절 원문/);
  }
});

test('긴 탐색에서도 처음 확인한 사실과 최근 입력만 보존하고 최종 단계 수를 기록한다', async (t) => {
  const { start, create, reports } = setup(
    t,
    navigate('tab', '새 메시지 확인', { matched: true, fact: '읽기 전 2건' }),
    ...Array.from({ length: 15 }, (_, i) =>
      navigate('scroll', '다음 항목', { fact: `목록 ${i + 1}번째 화면` }),
    ),
    review('completed', '두 건의 내용을 확인했어.', true),
  );
  start('navigate');
  await flush();
  const input = JSON.stringify(create.mock.calls.at(-1).arguments[0].input);
  assert.match(input, /읽기 전 2건.*목록 15번째 화면/);
  assert.doesNotMatch(input, /목록 1번째 화면/);
  assert.equal(reports.at(-1).status, 'completed');
  assert.equal(reports.at(-1).screenProgress.inputs, 16);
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

for (const automatic of [false, true]) {
  test(`카드와 대상 클릭을 한 번에 실행하고 결과 화면만 확인한다 · ${automatic ? '항상 허용' : '직접 승인'}`, async (t) => {
    setAlwaysAllow(automatic);
    t.after(() => setAlwaysAllow(false));
    const actions = [click, { ...click, x: 1 }];
    const call = { ...propose.output[0], actions };
    const { start, inputs, create, approvals, reports } = setup(
      t,
      { ...propose, output: [call] },
      review('completed', '카드가 사용됐어.'),
    );
    inputs.prepare.mock.mockImplementationOnce(async () => ({ id: 1, title: '게임', batch: true }));
    inputs.takeReview.mock.mockImplementationOnce(() => ({
      ...inputs.prepare.mock.calls[0].arguments[4],
      sent: actions,
      message: '동작 2개를 보냈어요.',
    }));
    start('actions', { summary: '카드 한 장을 적에게 사용해 줘' });
    await flush();
    assert.equal(approvals.length, automatic ? 0 : 1);
    if (!automatic) {
      assert.equal(inputs.runTaskInput.mock.callCount(), 0);
      assert.deepEqual(approvals[0].request.actions, actions);
      approvals[0].resolve({ kind: 'batch' });
      await flush();
    }
    assert.equal(inputs.runTaskInput.mock.callCount(), 1);
    assert.equal(inputs.runTaskInput.mock.calls[0].arguments[1], 'batch');
    assert.equal(inputs.runTaskInput.mock.calls[0].arguments[4], automatic);
    assert.equal(inputs.takeReview.mock.callCount(), 1);
    assert.equal(create.mock.callCount(), 2);
    const { input } = create.mock.calls[1].arguments[0];
    assert.deepEqual(input.at(-2), call);
    assert.equal(input.at(-1).type, 'computer_call_output');
    assert.equal(input.at(-1).call_id, call.call_id);
    assert.equal(JSON.stringify(input).match(/image\/png/g).length, 1);
    assert.equal(reports.at(-1).screenProgress.inputs, 2);
    assert.equal(reports.at(-1).status, 'completed');
  });
}

test('새 창을 여는 단축키 뒤의 이전 화면 좌표는 실행 이력과 다음 판단에 남기지 않는다', async (t) => {
  const shortcut = { type: 'keypress', keys: ['CTRL', 'N'] };
  const { start, inputs, create, approvals, reports } = setup(
    t,
    { ...propose, output: [{ ...propose.output[0], actions: [shortcut, click] }] },
    review('completed', '새 창이 열렸어.'),
  );
  inputs.prepare.mock.mockImplementationOnce(async () => ({
    id: 1,
    windows: ['브라우저'],
    keyboard: 'Ctrl + N',
    defaultWindowIndex: 0,
  }));
  start('actions', { summary: '브라우저 새 창 열어 줘' });
  await flush();
  assert.deepEqual(inputs.prepare.mock.calls[0].arguments[2], [shortcut]);
  assert.deepEqual(approvals[0].request.actions, [shortcut]);
  approvals[0].resolve({ kind: 'keyboard', windowIndex: 0 });
  await flush();
  assert.equal(reports.at(-1).screenProgress.inputs, 1);
  const input = JSON.stringify(create.mock.calls[1].arguments[0].input);
  assert.match(input, /keypress/);
  assert.doesNotMatch(input, /computer_call_output|click/);
});

test('묶음 도중 창을 잃으면 보낸 동작만 남기고 다음 화면 판단과 재입력을 중단한다', async (t) => {
  setAlwaysAllow(true);
  t.after(() => setAlwaysAllow(false));
  const actions = [
    click,
    { type: 'type', text: '검색할 본문' },
    { type: 'keypress', keys: ['ENTER'] },
  ];
  const { start, inputs, create, manager, reports } = setup(t, {
    ...propose,
    output: [{ ...propose.output[0], actions }],
  });
  inputs.prepare.mock.mockImplementationOnce(async () => ({
    id: 1,
    title: '검색',
    batch: true,
    keyboard: '텍스트 입력',
  }));
  inputs.runTaskInput.mock.mockImplementationOnce(async () => ({
    message: '동작 3개 중 2개를 보낸 뒤 멈췄어요.',
    sentTypes: [{ type: 'click' }, { type: 'type' }],
  }));
  const task = start('actions');
  await flush();
  assert.equal(reports.at(-1).status, 'failed');
  assert.equal(reports.at(-1).screenProgress.inputs, 2);
  assert.equal(create.mock.callCount(), 1);
  assert.equal(inputs.runTaskInput.mock.callCount(), 1);
  const steps = manager.get(task.id).screenSteps;
  assert.deepEqual(steps[0].sent, [{ type: 'click' }, { type: 'type' }]);
  assert.doesNotMatch(JSON.stringify(steps), /검색할 본문|keypress|"x":/);
});

test('항상 허용이면 클릭·키보드를 바로 실행하고 끄면 다음 단계부터 다시 확인한다', async (t) => {
  setAlwaysAllow(true);
  t.after(() => setAlwaysAllow(false));
  const key = { type: 'keypress', keys: ['SPACE'] };
  const suggest = (...actions) => ({ ...propose, output: [{ ...propose.output[0], actions }] });
  const { start, inputs, approvals, reports } = setup(
    t,
    suggest(click, key),
    suggest(key),
    navigate('confirm_click'),
  );
  inputs.prepare.mock.mockImplementation(async (id) => {
    if (id === 1) return { id, title: '게임', keyboard: 'Space' };
    if (id === 2)
      return { id, windows: ['목록', '게임'], defaultWindowIndex: 1, keyboard: 'Space' };
    return { id, title: '다른 화면' };
  });
  inputs.runTaskInput.mock.mockImplementation(async (id) => {
    if (id === 2) setAlwaysAllow(false);
    return { message: '입력 전송', frame: frame(id + 1) };
  });
  start('actions', { summary: '지금 보이는 게임을 한 턴 플레이해 줘' });
  await flush();
  assert.deepEqual(
    inputs.runTaskInput.mock.calls.map(({ arguments: args }) => [args[1], args[2], args[4]]),
    [
      ['keyboard', undefined, true],
      ['keyboard', 1, true],
    ],
  );
  assert.equal(approvals.length, 1);
  assert.match(approvals[0].request.reason, /3단계/);
  assert.equal(reports.at(-1).status, 'awaitingApproval');
  approvals[0].resolve('decline');
  await flush();
  assert.equal(reports.at(-1).status, 'cancelled');
});

test('항상 허용 중에도 여섯 번째 입력 후 새 화면에서 목표 달성을 확인한다', async (t) => {
  setAlwaysAllow(true);
  t.after(() => setAlwaysAllow(false));
  const { start, approvals, inputs, reports } = setup(
    t,
    ...Array.from({ length: 6 }, (_, index) =>
      navigate('confirm_click', '다음 카드 선택', { fact: `남은 카드 ${6 - index}장` }),
    ),
    review('completed', '이번 턴이 끝났어.'),
  );
  inputs.prepare.mock.mockImplementation(async (id) => ({ id, title: '게임 ' + id }));
  inputs.runTaskInput.mock.mockImplementation(async (id) => ({
    message: '클릭',
    frame: frame(id + 1),
  }));
  start('actions');
  await flush();
  assert.equal(approvals.length, 0);
  assert.equal(inputs.runTaskInput.mock.callCount(), 6);
  assert.equal(inputs.takeReview.mock.callCount(), 6);
  assert.equal(reports.at(-1).status, 'completed');
  assert.equal(reports.at(-1).result, '이번 턴이 끝났어.');
});

test('항상 허용 중에도 대상 창이 불확실하거나 Esc를 등록할 수 없으면 직접 확인한다', async (t) => {
  setAlwaysAllow(true);
  t.after(() => setAlwaysAllow(false));
  for (const issue of ['창 선택', '창 불일치', 'Esc']) {
    const { start, approvals, inputs } = setup(t, navigate('open_row'));
    if (issue === '창 선택') {
      inputs.prepare.mock.mockImplementationOnce(async () => ({
        id: 1,
        windows: ['A', 'B'],
        keyboard: 'Space',
      }));
    } else if (issue === '창 불일치') {
      inputs.prepare.mock.mockImplementationOnce(async () => ({ id: 1, title: '다른 창' }));
    } else t.mock.method(hotkey, 'register', () => false);
    start('navigate');
    await flush();
    assert.equal(inputs.runTaskInput.mock.callCount(), 0);
    assert.match(approvals[0].request.reason, issue === 'Esc' ? /Esc/ : /대상 창/);
    approvals[0].resolve('cancel');
    await flush();
  }
});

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
  assert.match(approvals[0].request.reason, /1단계.*키보드/);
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
  assert.match(approvals[1].request.reason, /3단계/);
  assert.equal(create.mock.calls[1].arguments[0].text.format.name, 'screen_navigation');
  assert.match(JSON.stringify(create.mock.calls[2].arguments[0].input), /CTRL.*scroll/);
  approvals[1].resolve('decline');
  await flush();
  assert.equal(reports.at(-1).status, 'cancelled');
});

const scrollPages = () =>
  Array.from({ length: 7 }, (_, index) =>
    navigate('scroll', '다음 페이지 확인', { fact: `${index + 1}페이지가 보임` }),
  );

for (const mode of ['actions', 'navigate']) {
  test(`${mode} 작업은 화면이 계속 바뀌면 일곱 번 스크롤한 다음 결과를 확인한다`, async (t) => {
    const { start, approvals, inputs, reports, create } = setup(
      t,
      ...scrollPages(),
      review('completed', '마지막 페이지에서 새 항목을 찾았어.'),
    );
    start(mode, { summary: '새 항목을 확인해 줘' });
    await flush();
    assert.equal(approvals.length, 0);
    assert.equal(inputs.runTaskInput.mock.callCount(), 7);
    assert.equal(create.mock.callCount(), 8);
    assert.equal(reports.at(-1).status, 'completed');
    assert.match(reports.at(-1).result, /마지막 페이지/);
  });
}

test('같은 화면에서 같은 스크롤이 반복되면 진행을 멈춘다', async (t) => {
  const { start, inputs, reports } = setup(t, ...Array(5).fill(navigate('scroll')));
  start('navigate');
  await flush();
  assert.equal(inputs.runTaskInput.mock.callCount(), 3);
  assert.equal(reports.at(-1).status, 'failed');
  assert.match(reports.at(-1).error, /스크롤|반복/);
});

test('중간 경로만 바꿔 같은 곳을 계속 드래그하면 네 번째 입력 전에 멈춘다', async (t) => {
  setAlwaysAllow(true);
  t.after(() => setAlwaysAllow(false));
  const gestures = Array.from({ length: 4 }, (_, i) => ({
    ...propose,
    output: [
      {
        ...propose.output[0],
        actions: [
          { type: 'drag', path: [drag.path[0], ...Array(i).fill(drag.path[0]), drag.path[1]] },
        ],
      },
    ],
  }));
  const { start, inputs, reports, create } = setup(t, ...gestures);
  start('actions', { summary: '카드 한 장 사용해 줘' });
  await flush();
  assert.match(create.mock.calls[0].arguments[0].instructions, /하나의 drag.path/);
  assert.equal(inputs.runTaskInput.mock.callCount(), 3);
  assert.match(reports.at(-1).error, /반복/);
});

test('여러 번 조작한 뒤에도 Esc를 누르면 늦게 도착한 동작을 실행하지 않는다', async (t) => {
  const late = Promise.withResolvers();
  const { start, inputs, reports } = setup(t, ...scrollPages(), late.promise);
  start('navigate');
  await flush();
  assert.equal(inputs.runTaskInput.mock.callCount(), 7);
  escape();
  late.resolve(navigate('tab'));
  await flush();
  assert.equal(inputs.runTaskInput.mock.callCount(), 7);
  assert.equal(reports.at(-1).status, 'cancelled');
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
  const actions = [click, text, { type: 'keypress', keys: ['ENTER'] }];
  const { start, inputs, approvals, manager, reports } = setup(
    t,
    {
      ...propose,
      output: [{ ...propose.output[0], actions }],
    },
    answer('설명이야.'),
  );
  inputs.prepare.mock.mockImplementationOnce(async () => ({
    id: 1,
    title: '테스트 창',
    keyboard: '텍스트 입력',
    batch: true,
  }));
  const old = start('actions', { summary: '테스트 검색해 줘' });
  await flush();
  assert.deepEqual(approvals[0].request.actions, actions);
  const current = start('describe', { intent: 'correct', targetTaskNumber: old.number });
  approvals[0].resolve({ kind: 'batch' });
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
