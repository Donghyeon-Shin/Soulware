import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import { taskLabel } from '../app/lib/status/taskLabels.ts';
import { analyzeTask } from '../src/task/analyze.ts';
import { createTaskManager } from '../src/task/index.ts';
import { startOrchestrator } from '../src/task/orchestrator.ts';

// 단색 한 픽셀과 가상 입력으로 Main의 위임부터 재확인까지 검증한다.
const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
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
    nativeImage: {
      createFromBitmap(bitmap, size) {
        assert.deepEqual([...bitmap], [3, 2, 1, 255]);
        assert.deepEqual(size, { width: 1, height: 1 });
        return { toPNG: () => Buffer.from(png, 'base64') };
      },
    },
  },
});
const { setupComputerUse } = await import('../src/task/computerUse.ts');
const frame = (id) => ({ id, width: 1, height: 1, rgba: Uint8Array.of(1, 2, 3, 255).buffer });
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
  function execute(task) {
    return startOrchestrator(manager, task, {
      computerUse: screen,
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
  return { start, execute, manager, session, create, inputs, capture, reports, approvals, screen };
}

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
    navigate('tab', '잘못된 좌표', { x: 1 }),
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
