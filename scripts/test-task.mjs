import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { countTokens } from 'gpt-tokenizer/encoding/o200k_base';
import { APIConnectionError, APIConnectionTimeoutError } from 'openai';
import { createLiveTaskFeedback } from '../app/lib/liveTaskFeedback.ts';
import { getTaskPose } from '../app/lib/status/avatar.ts';
import { taskActivity, taskLabel } from '../app/lib/status/taskLabels.ts';
import { getTaskContext, isTaskContext } from '../app/lib/transcript.ts';
import { isAlwaysAllowed, setAlwaysAllow } from '../src/approval/settings.ts';
import { analyzeTask } from '../src/task/analyze.ts';
import { appNames, matchesAppName, mentionsApp } from '../src/task/appName.ts';
import { codexReport, startCodexTask } from '../src/task/codex.ts';
import { createTaskManager, managerReport } from '../src/task/index.ts';
import { llmReport, startLlmTask } from '../src/task/llm.ts';
import { startOrchestrator } from '../src/task/orchestrator.ts';

const plan = { executor: 'codex', instruction: '다운로드 폴더에서 PDF 개수 조회' };

// 실제 결제 없이 Responses API 호출 인자와 처리 결과를 확인한다.
const correction = {
  intent: 'correct',
  capabilityAnswer: null,
  executor: 'llm',
  webSearch: false,
  screenMode: null,
  targetApp: null,
  targetAppName: null,
  windowAction: null,
  windowMove: null,
  workingDirectory: null,
  answerTo: null,
  targetTaskNumber: 1,
  summary: '수학의 리만 가설 검색',
  question: null,
};
const response = (analysis) => ({
  status: 'completed',
  output_text: JSON.stringify({
    capabilityAnswer: null,
    webSearch: false,
    screenMode: null,
    targetApp: null,
    targetAppName: null,
    windowAction: null,
    windowMove: null,
    ...analysis,
  }),
});

test('한 번의 분석으로 도구를 선택하고 정정이 들어오면 바뀐 요청을 기준으로 다시 고른다', async () => {
  const manager = createTaskManager();
  const signal = new AbortController().signal;
  const samples = [
    ['다운로드 폴더의 문서 요약해 줘', 'codex', 'Codex 선택'],
    ['아니 지금 열려 있는 탭의 표를 설명해 줘', 'computerUse', '정정 반영 · Computer Use 선택'],
    ['그게 아니라 최신 연구를 찾아서 정리해 줘', 'llm', '정정 반영 · LLM 선택'],
  ];
  let calls = 0;
  for (const [index, [request, executor, label]] of samples.entries()) {
    const task = manager.create(String(index), request);
    const analysis = {
      intent: index === 0 ? 'new' : 'correct',
      answerTo: null,
      targetTaskNumber: index || null,
      executor,
      webSearch: executor === 'llm',
      screenMode: executor === 'computerUse' ? 'describe' : null,
      workingDirectory: index === 0 ? 'downloads' : null,
      summary: request,
      question: null,
    };
    const create = (body) => {
      calls++;
      const { schema } = body.text.format;
      assert.ok(schema.required.includes('executor'));
      assert.ok(schema.required.includes('capabilityAnswer'));
      assert.ok(schema.required.includes('workingDirectory'));
      assert.ok(schema.required.includes('webSearch'));
      assert.ok(schema.required.includes('screenMode'));
      assert.ok(schema.required.includes('targetApp'));
      assert.ok(schema.required.includes('targetAppName'));
      assert.ok(schema.required.includes('windowAction'));
      assert.ok(schema.required.includes('windowMove'));
      assert.deepEqual(schema.properties.screenMode.enum, [
        'describe',
        'navigate',
        'actions',
        null,
      ]);
      assert.deepEqual(schema.properties.executor.enum, ['codex', 'computerUse', 'llm', null]);
      const previous = JSON.parse(body.input).tasks.at(-1);
      if (index) assert.equal(previous.analysis.executor, samples[index - 1][1]);
      return response(analysis);
    };
    const result = await analyzeTask({ responses: { create } }, manager, task.id, signal);
    assert.equal(result.status, 'analyzed');
    assert.equal(result.analysis.executor, executor);
    assert.equal(result.analysis.webSearch, executor === 'llm');
    assert.equal(result.analysis.screenMode, analysis.screenMode);
    assert.equal(result.executor, undefined);
    assert.equal(result.instruction, undefined);
    assert.equal(taskLabel({ ...result, selectedExecutor: result.analysis.executor }), label);
    if (index) assert.equal(manager.list()[index - 1].status, 'cancelled');
  }
  assert.equal(calls, samples.length);
});

test('화면 안내, 읽기 전용 탐색과 승인 조작을 구분하고 지원 여부 질문은 실행하지 않는다', async () => {
  const manager = createTaskManager();
  const signal = new AbortController().signal;
  for (const [request, screenMode] of [
    ['검색 버튼은 어디에 있어?', 'describe'],
    ['카톡에서 민지 대화방 열어 줘', 'navigate'],
    ['민지 대화방 열고 안녕이라고 보내 줘', 'actions'],
    ['검색 버튼 눌러 줘', 'actions'],
    ['화면 클릭도 지원해?', null],
  ]) {
    const task = manager.create(request, request);
    const create = () =>
      response({
        ...correction,
        intent: screenMode ? 'new' : 'capability',
        capabilityAnswer: screenMode ? null : '화면에 보이는 버튼을 클릭할 수 있어.',
        executor: screenMode ? 'computerUse' : null,
        targetTaskNumber: null,
        summary: request,
        screenMode,
      });
    const result = await analyzeTask({ responses: { create } }, manager, task.id, signal);
    assert.equal(result.status, screenMode ? 'analyzed' : 'completed');
    assert.equal(result.analysis.screenMode, screenMode);
    assert.equal(result.executor, undefined);
    if (!screenMode) assert.equal(manager.startExecution(task.id, signal), undefined);
  }
});

test('가능 여부는 한 번의 분석으로 답하고, 이어지는 상태 확인과 한 턴 실행 요청을 구분한다', async (t) => {
  const manager = createTaskManager();
  const signal = new AbortController().signal;
  const { feedback, sent, logs } = mockFeedback();
  const first = manager.create('ask', '여기서 혹시 네가 플레이를 대신해줄 수 있을까');
  feedback.trackTask(first.id, first.delegationId);
  const answer = '한 턴 조작은 시도해 볼 수 있어. 계속 자동으로 플레이할 수는 없어.';
  const create = t.mock.fn(() =>
    response({
      ...correction,
      intent: 'capability',
      executor: null,
      targetTaskNumber: null,
      summary: '대신 플레이가 가능한지 묻는다.',
      capabilityAnswer: answer,
    }),
  );
  const task = await analyzeTask({ responses: { create } }, manager, first.id, signal);
  assert.equal(task.status, 'completed');
  assert.equal(task.result, answer);
  assert.equal(startOrchestrator(manager, task, { signal }), undefined);
  const report = managerReport(task);
  assert.equal(report.analysis, undefined);
  assert.equal(report.selectedExecutor, undefined);
  assert.equal(report.capabilityAnswer, answer);
  assert.match(taskLabel(report), /가능 여부 답변 · 실행 안 함/);
  feedback.send(first.delegationId, [report]);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, 'session.commentary.append');
  assert.equal(sent[0].delegation_id, first.delegationId);
  assert.equal(sent[0].content, `가능 여부 답변 · 실행 안 함\n${answer}`);
  feedback.handle({
    type: 'session.commentary.appended',
    client_event_id: sent[0].event_id,
    start_ms: 1,
  });
  assert.match(logs[0], /가능 여부 답변 전달/);
  assert.equal(feedback.latestQuestion(), undefined);
  const check = manager.create('check', '지금 하고 있는 거야?');
  const status = await analyzeTask({ responses: { create } }, manager, check.id, signal);
  assert.equal(create.mock.callCount(), 1);
  assert.match(managerReport(status).statusAnswer, /위임 #1.*실제 작업은 시작하지 않았어요/);
  assert.equal(taskActivity(manager.list()), '진행 중인 작업 없음');
  const play = manager.create('play', '여기 있는 1턴 한 번 네가 플레이해주라고');
  const action = () =>
    response({
      ...correction,
      intent: 'new',
      executor: 'computerUse',
      screenMode: 'actions',
      targetTaskNumber: null,
      summary: '현재 화면에서 한 턴 플레이',
    });
  const ready = await analyzeTask({ responses: { create: action } }, manager, play.id, signal);
  assert.equal(managerReport(ready).selectedExecutor, 'computerUse');
  assert.equal(ready.analysis.targetApp, null);
  assert.equal(ready.analysis.screenMode, 'actions');
});

test('타이머 옆의 활동 표시와 아바타가 실제 작업 상태를 따라간다', () => {
  const manager = createTaskManager();
  const first = manager.create('first', '파일 확인');
  assert.equal(taskActivity(manager.list()), '요청 분석 중');
  assert.equal(getTaskPose(manager.list()), 'thinking');
  manager.update(first.id, { status: 'analyzing' });
  manager.update(first.id, { status: 'running', ...plan });
  assert.equal(taskActivity(manager.list()), 'Codex 실행 중');
  const second = manager.create('second', '요약해 줘');
  assert.equal(taskActivity(manager.list()), '실행 중 1건 · 요청 분석 중 1건');
  assert.equal(getTaskPose(manager.list()), 'focus');
  manager.update(first.id, { status: 'awaitingApproval', ...plan });
  manager.update(second.id, { status: 'cancelled' });
  assert.equal(taskActivity(manager.list()), 'Codex 승인 대기 중');
  assert.equal(getTaskPose(manager.list()), 'idle');
  manager.update(first.id, { status: 'cancelled' });
  assert.equal(taskActivity(manager.list()), '진행 중인 작업 없음');
  assert.equal(
    taskActivity([{ status: 'queued' }, { status: 'clarifying' }]),
    '실행 대기 중 1건 · 추가 확인 대기 중 1건',
  );
});

test('앱 이름 대조는 공백·대소문자와 조사를 허용하고 더 긴 영문 이름과 판본은 구분한다', () => {
  assert.ok(mentionsApp('Blue writer에서 작업해 줘', 'BlueWriter'));
  assert.ok(mentionsApp('C++ (Preview) 열어 줘', 'C++ (Preview)'));
  assert.ok(mentionsApp('별 빛 게임 2를 켜 줘', '별빛 게임 2'));
  assert.equal(mentionsApp('WriterPad 열어 줘', 'Writer'), false);
  assert.equal(mentionsApp('BlueWriter 열어 줘', 'Writer'), false);
  assert.equal(mentionsApp('별빛 게임 20 열어 줘', '별빛 게임 2'), false);
});

test('앱 이름 끝에 말한 숫자는 판본 비교에만 쓰고 실제 제품명은 그대로 대조한다', () => {
  const names = appNames('슬더슬 투', 'Slay the Spire 2');
  assert.deepEqual(names, ['슬더슬 투', 'Slay the Spire 2']);
  assert.equal(matchesAppName('SlayTheSpire2', names), true);
  assert.equal(matchesAppName('SlayTheSpire', names), false);
  assert.equal(matchesAppName('SlayTheSpire2Launcher', names), false);
  assert.deepEqual(appNames('별 여행 TWO', 'Star Journey 2'), ['별 여행 TWO', 'Star Journey 2']);
  assert.deepEqual(appNames('별 7 투', 'Star 7 2'), ['별 7 투', 'Star 7 2']);
  assert.deepEqual(appNames('카톡', 'KakaoTalk'), ['카톡', 'KakaoTalk']);
});

test('판본이 빠지거나 다르면 제품명 후보를 제외하고 단어 일부를 숫자로 읽지 않는다', () => {
  for (const [spoken, product] of [
    ['별 여행 투', 'Star Journey'],
    ['별 여행 투', 'Star Journey 1'],
    ['별 여행 2', 'Star Journey 3'],
    ['별 여행', 'Star Journey 2'],
    ['게임 전투', 'Game 2'],
    ['별 7 투', 'Star 8 2'],
  ]) {
    assert.deepEqual(appNames(spoken, product), [spoken]);
  }
});

test('앱 실행과 사이트 열기는 Codex로, 창 조작과 화면 확인은 Computer Use로 구분한다', async () => {
  const manager = createTaskManager();
  const signal = new AbortController().signal;
  for (const [request, screenMode, targetApp, targetAppName, windowAction, windowMove = null] of [
    ['메모장 앞으로 가져와', 'navigate', '메모장', 'Notepad', 'show'],
    ['카톡 열어 줘', null, '카톡', 'KakaoTalk', 'open'],
    ['크롬 새 창 하나 열고 맨 앞에 띄워 줘', null, '크롬', 'Google Chrome', 'newWindow'],
    ['크롬 새 창에서 유튜브 열어 줘', null, null, null, null],
    ['메모장에서 글을 입력해 줘', 'actions', '메모장', 'Notepad', 'prepare'],
    ['슬더스 2 실행해 줘', null, '슬더스 2', 'Slay the Spire 2', 'open'],
    ['메모장 좀 숨겨 줘', 'navigate', '메모장', 'Notepad', 'minimize'],
    ['메모장 종료해 줘', 'actions', '메모장', 'Notepad', 'close'],
    ['메모장 창 오른쪽으로 옮겨 줘', 'actions', '메모장', 'Notepad', null, 'right'],
    ['카톡에서 친구 목록 봐 줘', 'navigate', '카톡', 'KakaoTalk', 'prepare'],
    ['VS Code에서 검색어를 입력해 줘', 'actions', 'VS Code', 'Visual Studio Code', null],
    ['지금 화면에 메모장 보여?', 'describe', null, null, null],
    ['현재 창에서 아래로 내려 줘', 'navigate', null, null, null],
  ]) {
    const task = manager.create(request, request);
    const create = () =>
      response({
        ...correction,
        intent: 'new',
        executor: screenMode ? 'computerUse' : 'codex',
        targetTaskNumber: null,
        summary: request,
        screenMode,
        targetApp,
        targetAppName,
        windowAction,
        windowMove,
      });
    const { analysis } = await analyzeTask({ responses: { create } }, manager, task.id, signal);
    assert.equal(analysis.executor, screenMode ? 'computerUse' : 'codex');
    assert.equal(analysis.screenMode, screenMode);
    assert.equal(analysis.targetApp, targetApp);
    assert.equal(analysis.targetAppName, targetAppName);
    assert.equal(analysis.windowAction, windowAction);
    assert.equal(analysis.windowMove, windowMove);
  }
});

test('화면 설명이나 잘못된 앱 형식으로는 창을 전환하지 않는다', async () => {
  const manager = createTaskManager();
  const signal = new AbortController().signal;
  const request = '메모장 앞으로 가져와 줘';
  const app = {
    ...correction,
    intent: 'new',
    executor: 'computerUse',
    targetTaskNumber: null,
    summary: request,
    screenMode: 'navigate',
    targetApp: '메모장',
    targetAppName: 'Notepad',
    windowAction: 'show',
  };
  for (const change of [
    { targetApp: undefined },
    { targetApp: '' },
    { targetApp: null },
    { targetApp: null, targetAppName: null },
    { targetAppName: 'C:/Windows/notepad.exe' },
    { targetAppName: 'notepad.exe' },
    { targetAppName: 'Notepad --help' },
    { screenMode: 'describe', windowAction: null },
    { screenMode: 'actions' },
    { screenMode: null, executor: 'codex', windowAction: null },
    { screenMode: null, executor: 'codex', windowAction: 'prepare' },
    { screenMode: null, executor: 'codex', windowAction: 'open', targetAppName: 'notepad.exe' },
    { windowAction: 'false' },
    { windowAction: 'open' },
    { windowAction: 'newWindow' },
    { windowAction: 'open', screenMode: 'actions' },
    { windowAction: 'prepare', screenMode: 'actions', windowMove: 'right' },
    { windowAction: 'close', screenMode: 'navigate' },
    { windowAction: 'close', screenMode: 'actions', targetApp: null, targetAppName: null },
    { windowMove: 'right' },
    { windowMove: 'diagonal', screenMode: 'actions', windowAction: null },
  ]) {
    const task = manager.create(crypto.randomUUID(), request, [{ speaker: 'AI', text: 'Chrome' }]);
    const create = () => response({ ...app, ...change });
    const result = await analyzeTask({ responses: { create } }, manager, task.id, signal);
    assert.equal(result.status, 'failed');
    assert.equal(manager.startExecution(task.id, signal), undefined);
  }
});

const appPlan = {
  ...correction,
  intent: 'new',
  targetTaskNumber: null,
  summary: '메신저에서 새봄에게 안녕이라고 보내기',
  executor: 'computerUse',
  screenMode: 'actions',
  targetApp: '별톡',
  targetAppName: 'Star Chat',
  windowAction: 'prepare',
};

test('수신인만 고친 답변은 방금 질문한 요청의 앱을 사용하고 조회에는 이름만 보낸다', async (t) => {
  for (const targetApp of ['별빛메신저', '별톡']) {
    const manager = createTaskManager();
    const question = decide(
      manager,
      '별빛메신저에서 새별에게 안녕이라고 보내 줘',
      'unknown',
      null,
      '새별 맞아?',
    );
    const task = manager.create('answer', '새별이 아니라 새봄이야');
    const lookup = t.mock.fn(async () => ({ product: 'Star Chat', aliases: ['별빛메신저'] }));
    const create = () =>
      response({ ...appPlan, targetApp, intent: 'clarify', answerTo: 1, targetTaskNumber: 1 });
    const result = await analyzeTask(
      { responses: { create } },
      manager,
      task.id,
      new AbortController().signal,
      question.id,
      lookup,
    );
    assert.equal(result.status, 'analyzed');
    assert.equal(result.analysis.summary, appPlan.summary);
    assert.equal(result.analysis.targetApp, '별빛메신저');
    assert.equal(manager.get(question.id).status, 'cancelled');
    if (targetApp === '별톡')
      assert.deepEqual(lookup.mock.calls[0].arguments[0], ['별톡', 'Star Chat']);
    else assert.equal(lookup.mock.callCount(), 0);
  }
});

test('PC에서 찾은 후보가 발화와 다르면 실행하지 않고 직전 질문에 대한 확인 후 원래 요청을 복원한다', async (t) => {
  const manager = createTaskManager();
  const signal = new AbortController().signal;
  const lookup = t.mock.fn(async () => ({ product: 'Star Chat', aliases: ['별빛메신저'] }));
  const task = manager.create('request', '별챗에서 새봄한테 안녕이라고 보내 줘', [
    { speaker: 'AI', text: '별빛메신저' },
  ]);
  const first = await analyzeTask(
    { responses: { create: () => response(appPlan) } },
    manager,
    task.id,
    signal,
    undefined,
    lookup,
  );
  assert.equal(first.status, 'clarifying');
  assert.match(first.question, /Star Chat/);
  assert.equal(manager.startExecution(first.id, signal), undefined);
  assert.equal(startOrchestrator(manager, first, { signal }), undefined);
  const reply = manager.create('reply', '내가 말한 게 바로 그 앱이야');
  const create = ({ input }) => {
    const { tasks } = JSON.parse(input);
    assert.equal(tasks[0].pendingApp.targetAppName, 'Star Chat');
    return response({
      ...appPlan,
      intent: 'clarify',
      answerTo: 1,
      targetTaskNumber: 1,
      summary: '다른 내용으로 변경',
    });
  };
  const result = await analyzeTask(
    { responses: { create } },
    manager,
    reply.id,
    signal,
    first.id,
    lookup,
  );
  assert.equal(result.status, 'analyzed');
  assert.equal(result.analysis.targetAppName, 'Star Chat');
  assert.equal(result.analysis.summary, appPlan.summary);
  assert.equal(manager.get(first.id).status, 'cancelled');
  assert.equal(lookup.mock.callCount(), 1);
});

test('후보를 모르면 앱 이름만 다시 묻고, 부정하거나 취소한 요청은 실행하지 않는다', async () => {
  for (const intent of ['unknown', 'cancel']) {
    const manager = createTaskManager();
    const signal = new AbortController().signal;
    const task = manager.create('request', '그 앱에서 안녕 보내 줘');
    const lookup = async () =>
      intent === 'cancel' ? { product: 'Star Chat', aliases: [] } : undefined;
    const first = await analyzeTask(
      { responses: { create: () => response(appPlan) } },
      manager,
      task.id,
      signal,
      undefined,
      lookup,
    );
    assert.equal(first.status, 'clarifying');
    if (intent === 'unknown') assert.match(first.question, /앱 이름/);
    const reply = manager.create('reply', intent === 'unknown' ? '아닌데' : '그만해');
    const create = () =>
      response({
        ...correction,
        intent,
        executor: null,
        answerTo: 1,
        targetTaskNumber: 1,
        question: intent === 'unknown' ? '어떤 앱이야?' : null,
      });
    const result = await analyzeTask(
      { responses: { create } },
      manager,
      reply.id,
      signal,
      first.id,
      lookup,
    );
    assert.equal(result.status, intent === 'cancel' ? 'completed' : 'clarifying');
    assert.equal(manager.startExecution(reply.id, signal), undefined);
    assert.equal(manager.get(first.id).status, 'cancelled');
  }
});

test('앱을 조회하는 사이 취소되면 늦게 찾은 앱을 실행하거나 질문하지 않는다', async () => {
  const manager = createTaskManager();
  const task = manager.create('request', '별빛메신저 열어 줘');
  const lookup = async () => {
    manager.update(task.id, { status: 'cancelled' });
    return { product: 'Star Chat', aliases: ['별빛메신저'] };
  };
  const result = await analyzeTask(
    { responses: { create: () => response(appPlan) } },
    manager,
    task.id,
    new AbortController().signal,
    undefined,
    lookup,
  );
  assert.equal(result, undefined);
  assert.equal(manager.get(task.id).status, 'cancelled');
});

test('앱을 직접 말한 실행 재요청은 앞선 확인 질문에 묶이지 않는다', async () => {
  const { manager, options } = codexSession();
  const waiting = decide(manager, '다시 해 줘', 'unknown', null, '어떤 작업을 말하는 거야?');
  const task = manager.create('open', '그냥 별 여행 2를 다시 실행해 줘');
  const create = () =>
    response({
      ...correction,
      intent: 'retry',
      executor: 'codex',
      targetApp: '별 여행 2',
      targetAppName: 'Star Journey 2',
      windowAction: 'open',
      summary: '별 여행 2 실행',
      targetTaskNumber: waiting.number,
      answerTo: waiting.number,
    });
  const result = await analyzeTask(
    { responses: { create } },
    manager,
    task.id,
    options.signal,
    waiting.id,
  );
  assert.equal(result.status, 'analyzed');
  assert.equal(result.analysis.intent, 'new');
  assert.equal(result.analysis.targetTaskNumber, null);
  assert.equal(manager.get(waiting.id).status, 'cancelled');
  assert.equal(manager.startExecution(result.id, options.signal).task.executor, 'codex');
});

test('실패한 앱 실행을 다시 요청하면 같은 앱과 창 동작으로 Codex를 새로 시작한다', async (t) => {
  for (const windowAction of ['open', 'newWindow']) {
    const { manager, options, reports } = codexSession();
    const first = manager.create('first', '별빛 편집기 열어 줘');
    manager.startAnalysis(first.id, options.signal);
    manager.applyAnalysis(first.id, {
      ...correction,
      intent: 'new',
      targetTaskNumber: null,
      executor: 'codex',
      summary: first.originalRequest,
      targetApp: '별빛 편집기',
      targetAppName: 'Star Editor',
      windowAction,
    });
    manager.startExecution(first.id, options.signal);
    const failed = manager.update(first.id, { status: 'failed', error: '창 확인 시간 초과' });
    const task = manager.create('retry', '다시 실행해 줘');
    const create = () =>
      response({
        ...correction,
        intent: 'retry',
        executor: windowAction === 'open' ? 'codex' : 'computerUse',
        screenMode: windowAction === 'open' ? null : 'navigate',
        summary: task.originalRequest,
      });
    const result = await analyzeTask({ responses: { create } }, manager, task.id, options.signal);
    const prepareLaunch = t.mock.fn(() => assert.fail);
    const prepareApp = t.mock.fn(async () => ({ result: '전경 창 확인' }));
    const execution = startOrchestrator(manager, result, { ...options, prepareLaunch, prepareApp });
    assert.equal(execution.report.selectedExecutor, 'codex');
    await new Promise(setImmediate);
    assert.equal(reports.at(-1).status, 'completed');
    assert.equal(prepareApp.mock.calls[0].arguments[3], windowAction);
    const [request] = prepareLaunch.mock.calls[0].arguments;
    assert.equal(request.taskNumber, task.number);
    assert.deepEqual(request.names, ['별빛 편집기', 'Star Editor']);
    assert.equal(manager.get(first.id), failed);
  }
});

test('대상을 생략한 재시도는 원래 앱을 복원하고 후속 작업은 제품명을 임의로 바꾸지 않는다', async () => {
  const manager = createTaskManager();
  const signal = new AbortController().signal;
  const analyze = (request, change) => {
    const task = manager.create(crypto.randomUUID(), request);
    const create = () =>
      response({
        ...correction,
        summary: request,
        executor: 'computerUse',
        screenMode: 'navigate',
        targetApp: '메모장',
        targetAppName: 'Notepad',
        ...change,
      });
    return analyzeTask({ responses: { create } }, manager, task.id, signal);
  };
  const first = await analyze('메모장 앞으로 가져와 줘', {
    intent: 'new',
    targetTaskNumber: null,
    windowAction: 'show',
  });
  manager.startExecution(first.id, signal);
  manager.update(first.id, { status: 'failed', error: '창을 찾지 못함' });
  const other = { intent: 'retry', targetApp: '편집기', targetAppName: 'Editor' };
  const show = await analyze('편집기 앞으로 가져와 줘', { ...other, windowAction: 'show' });
  assert.equal(show.analysis.intent, 'new');
  assert.equal(show.analysis.targetAppName, 'Editor');
  const different = await analyze('편집기에서 다시 해 줘', other);
  assert.equal(different.status, 'clarifying');
  assert.equal(manager.startExecution(different.id, signal), undefined);
  const retry = await analyze('다시 해 줘', { intent: 'retry', targetAppName: 'Chrome' });
  assert.equal(retry.analysis.targetAppName, 'Notepad');
  assert.equal(retry.analysis.windowAction, 'show');
  manager.startExecution(retry.id, signal);
  manager.update(retry.id, { status: 'completed', result: '창을 복원했어.' });
  const followUp = { intent: 'followUp', targetTaskNumber: retry.number };
  const invalid = await analyze('거기서 찾아 줘', { ...followUp, targetAppName: 'Chrome' });
  assert.equal(invalid.status, 'clarifying');
  assert.equal(manager.startExecution(invalid.id, signal), undefined);
  const valid = await analyze('거기서 찾아 줘', followUp);
  assert.equal(valid.analysis.targetAppName, 'Notepad');
  assert.equal(valid.analysis.windowAction, null);
});

test('도구가 누락되거나 의도와 맞지 않는 분석은 기존 작업을 바꾸지 않는다', async () => {
  const manager = createTaskManager();
  const first = decide(manager, '파일 검색', 'new', null);
  const invalid = [
    { ...correction, executor: undefined },
    { ...correction, executor: 'shell' },
    { ...correction, webSearch: 'true' },
    { ...correction, webSearch: undefined },
    { ...correction, webSearch: true, executor: 'codex' },
    { ...correction, screenMode: 'actions' },
    { ...correction, executor: 'codex', screenMode: 'navigate' },
    { ...correction, executor: 'computerUse', screenMode: undefined },
    { ...correction, executor: 'computerUse', screenMode: null },
    { ...correction, executor: 'computerUse', screenMode: 'review' },
    { ...correction, executor: null },
    { ...correction, intent: 'followUp', executor: null },
    { ...correction, workingDirectory: 'desktop' },
    { ...correction, executor: 'codex', workingDirectory: 123 },
    { ...correction, intent: 'cancel' },
    { ...correction, intent: 'status' },
    { ...correction, intent: 'capability' },
    { ...correction, intent: 'unknown', question: '어떤 파일이야?' },
  ];
  for (const [index, analysis] of invalid.entries()) {
    const task = manager.create(String(index), '후속 요청');
    const client = { responses: { create: () => response(analysis) } };
    const result = await analyzeTask(client, manager, task.id, new AbortController().signal);
    assert.equal(result.status, 'failed');
    assert.equal(result.analysis, undefined);
    assert.equal(manager.get(first.id), first);
  }
});

test('앞 작업이 분석 중이어도 새 정정을 처리하고, 동일한 작업은 한 번만 호출한다', async () => {
  const manager = createTaskManager();
  const first = manager.create('a', '이만가수 찾아줘');
  const signal = new AbortController().signal;
  const requests = [];
  let finish;
  const client = {
    responses: {
      create(body, options) {
        requests.push({ body, options });
        if (requests.length === 1)
          return new Promise((resolve) => {
            finish = resolve;
          });
        return response(correction);
      },
    },
  };
  const pending = analyzeTask(client, manager, first.id, signal);
  assert.equal(await analyzeTask(client, manager, first.id, signal), undefined);
  const second = manager.create('b', '가설이라고.', [{ speaker: '나', text: '아니, 수학의 리만' }]);
  const result = await analyzeTask(client, manager, second.id, signal);
  assert.equal(requests.length, 2);
  const { body, options } = requests[1];
  assert.equal(body.model, 'gpt-6.3-astra');
  assert.equal(body.reasoning.effort, 'medium');
  assert.equal(body.store, false);
  assert.equal(body.text.format.strict, true);
  assert.equal(options.maxRetries, 0);
  assert.equal(requests[0].options.signal.aborted, true);
  assert.equal(options.signal.aborted, false);
  assert.equal(signal.aborted, false);
  assert.deepEqual(JSON.parse(body.input), {
    tasks: [{ number: 1, status: 'analyzing', request: first.originalRequest }],
    originalRequest: second.originalRequest,
    recentConversation: second.recentConversation,
  });
  assert.equal(result.status, 'analyzed');
  assert.deepEqual(result.analysis, correction);
  const replaced = manager.get(first.id);
  assert.equal(replaced.status, 'cancelled');
  assert.deepEqual(replaced.changedBy, { number: 2, intent: 'correct' });
  assert.equal(replaced.originalRequest, '이만가수 찾아줘');
  finish(
    response({
      ...correction,
      intent: 'unknown',
      executor: null,
      targetTaskNumber: null,
      question: '수학 이야기야?',
    }),
  );
  assert.equal(await pending, undefined);
  assert.equal(manager.get(first.id), replaced);
  assert.equal(manager.get(second.id), result);
});

function decide(
  manager,
  request,
  intent,
  targetTaskNumber,
  question = null,
  answerTo = null,
  workingDirectory = null,
) {
  const task = manager.create(request, request);
  manager.update(task.id, { status: 'analyzing' });
  return manager.applyAnalysis(task.id, {
    intent,
    capabilityAnswer: intent === 'capability' ? '지원하는 기능이에요.' : null,
    answerTo,
    targetTaskNumber,
    executor: ['new', 'correct', 'clarify', 'followUp'].includes(intent) ? 'codex' : null,
    workingDirectory,
    summary: request,
    question,
  });
}

function requestAt(manager, request, workingDirectory, source = null) {
  return decide(
    manager,
    request,
    source ? 'followUp' : 'new',
    source,
    null,
    null,
    workingDirectory,
  );
}

const mockPath = (name) => resolve('mock-' + name);

// Codex 실행과 승인창도 모의 함수로 대체한다.
function codexResponse(
  result,
  question = null,
  context = { summary: '', files: [], folders: [] },
  voiceSummary = null,
) {
  return { status: 'completed', text: JSON.stringify({ result, voiceSummary, question, context }) };
}

function codexSession() {
  const session = new AbortController();
  const reports = [];
  const options = {
    version: '0.1.0',
    resolveCwd: async (requested, previous) =>
      requested ? mockPath(requested) : (previous ?? mockPath('home')),
    signal: session.signal,
    onUpdate: (report) => reports.push(report),
  };
  return { manager: createTaskManager(), session, options, reports };
}

test('오케스트레이터는 Codex의 최초 보고와 경로 확인 질문을 같은 위임으로 연결한다', async (t) => {
  const { manager, options, reports } = codexSession();
  const task = requestAt(manager, '자료 폴더 확인', 'documents/자료');
  // 폴더 확인 단계에서 멈춰 실제 Codex를 시작하지 않는다.
  const resolveCwd = t.mock.fn(async () => undefined);
  const execution = startOrchestrator(manager, task, { ...options, resolveCwd });
  assert.equal(execution.task, manager.get(task.id));
  assert.equal(execution.report.selectedExecutor, 'codex');
  assert.equal(execution.report.status, 'running');
  assert.equal(reports.length, 0);
  await new Promise(setImmediate);
  assert.equal(resolveCwd.mock.callCount(), 1);
  assert.equal(resolveCwd.mock.calls[0].arguments[0], 'documents/자료');
  assert.equal(reports.length, 1);
  assert.equal(reports[0].id, task.id);
  assert.equal(reports[0].status, 'clarifying');
  assert.ok(reports[0].question);
});

test('상태 조회와 취소는 오케스트레이터에서 새 실행을 시작하지 않는다', () => {
  const { manager, options, reports } = codexSession();
  const task = decide(manager, '파일 확인', 'new', null);
  manager.startExecution(task.id, options.signal);
  const status = decide(manager, '어디까지 했어?', 'status', task.number);
  assert.equal(startOrchestrator(manager, status, options), undefined);
  assert.equal(status.status, 'completed');
  assert.ok(status.result);
  const cancel = decide(manager, '취소해 줘', 'cancel', task.number);
  assert.equal(startOrchestrator(manager, cancel, options), undefined);
  assert.equal(manager.get(task.id).changedBy.number, cancel.number);
  assert.equal(reports.length, 0);
});

test('분석 중에는 고민하고 Codex 실행 중에만 타이핑한다. 승인 대기와 종료 시에는 쉰다', () => {
  let pose = 'idle';
  const manager = createTaskManager(() => {
    pose = getTaskPose(manager.list());
  });
  const signal = new AbortController().signal;
  const task = manager.create('a', plan.instruction);
  manager.startAnalysis(task.id, signal);
  assert.equal(pose, 'thinking');
  manager.applyAnalysis(task.id, {
    ...correction,
    intent: 'new',
    targetTaskNumber: null,
    executor: 'codex',
    workingDirectory: 'downloads',
    summary: plan.instruction,
  });
  assert.equal(pose, 'idle');
  manager.startExecution(task.id, signal);
  assert.equal(pose, 'focus');
  manager.update(task.id, { status: 'awaitingApproval', ...plan });
  assert.equal(pose, 'idle');
  manager.update(task.id, { status: 'running', ...plan });
  assert.equal(pose, 'focus');
  manager.update(task.id, { status: 'cancelled' });
  assert.equal(pose, 'idle');
});

test('새 요청을 분석해도 실행 중인 Codex에 집중하고, 실행이 먼저 끝나면 남은 분석을 따라간다', () => {
  const manager = createTaskManager();
  const signal = new AbortController().signal;
  const pose = () => getTaskPose(manager.list());
  const task = decide(manager, plan.instruction, 'new', null);
  manager.startExecution(task.id, signal);
  const next = manager.create('b', '다른 파일도 확인해 줘');
  manager.startAnalysis(next.id, signal);
  assert.equal(pose(), 'focus');
  decide(manager, '지금 뭐 해?', 'status', task.number);
  assert.equal(pose(), 'focus');
  manager.update(task.id, { status: 'completed', result: 'PDF 2개' });
  assert.equal(pose(), 'thinking');
  manager.update(next.id, { status: 'clarifying', question: '어떤 파일이야?' });
  assert.equal(pose(), 'idle');
  assert.equal(getTaskPose([{ ...task, executor: 'llm', status: 'running' }]), 'thinking');
});

test('분석한 Codex 요청을 한 번 실행하고 같은 위임에 최종 답을 저장한다', async (t) => {
  const { manager, options, reports } = codexSession();
  const task = manager.create('a', '거기서 개수 알려줘', [{ speaker: '나', text: '이전 발화' }]);
  const analysis = {
    ...correction,
    intent: 'new',
    targetTaskNumber: null,
    executor: 'codex',
    workingDirectory: 'downloads',
    summary: plan.instruction,
  };
  const client = { responses: { create: () => response(analysis) } };
  const analyzed = await analyzeTask(client, manager, task.id, options.signal);
  const run = t.mock.fn(async () => codexResponse('PDF 2개'));
  const running = startCodexTask(manager, analyzed, options, run);
  assert.equal(running.status, 'running');
  assert.equal(running.instruction, plan.instruction);
  assert.equal(taskLabel({ ...running, selectedExecutor: running.executor }), 'Codex 실행 중');
  assert.equal(startCodexTask(manager, analyzed, options, run), undefined);
  await new Promise(setImmediate);
  assert.equal(run.mock.callCount(), 1);
  const [, input] = run.mock.calls[0].arguments;
  assert.equal(input.cwd, mockPath('downloads'));
  assert.ok(input.instruction.includes(plan.instruction));
  assert.ok(!input.instruction.includes('이전 발화'));
  assert.equal(manager.get(task.id).result, 'PDF 2개');
  assert.equal(reports.length, 1);
  assert.equal(reports[0].id, task.id);
  assert.equal(taskLabel(reports[0]), 'Codex 완료 · PDF 2개');
});

test('병렬 작업마다 실행 위치와 결과 순서대로 파일·폴더 경로를 저장하고 화면에는 보내지 않는다', async () => {
  const { manager, options, reports } = codexSession();
  const first = requestAt(manager, '바탕화면 자료 폴더 PDF 확인', 'desktop');
  const second = requestAt(manager, '다운로드 폴더 영상 확인', 'downloads');
  const pending = Promise.withResolvers();
  startCodexTask(manager, first, options, () => pending.promise);
  const video = resolve(mockPath('downloads'), 'movie.mp4');
  startCodexTask(manager, second, options, async () =>
    codexResponse('영상 1개', null, { summary: '영상 조회', files: [video], folders: [] }),
  );
  await new Promise(setImmediate);
  assert.equal(manager.get(first.id).codexContext, undefined);
  const summary = '자료 폴더 하위의 PDF 3개를 수정일 순으로 확인';
  pending.resolve(
    codexResponse('PDF 3개', null, {
      summary,
      files: ['자료/Z.pdf', '자료/상반기/A.pdf', '자료/하반기/A.pdf'],
      folders: ['자료'],
    }),
  );
  await new Promise(setImmediate);

  const context = manager.get(first.id).codexContext;
  assert.deepEqual(context, {
    cwd: mockPath('desktop'),
    summary,
    files: ['자료/Z.pdf', '자료/상반기/A.pdf', '자료/하반기/A.pdf'].map((file) =>
      resolve(mockPath('desktop'), file),
    ),
    folders: [resolve(mockPath('desktop'), '자료')],
  });
  assert.ok(
    Object.isFrozen(context) && Object.isFrozen(context.files) && Object.isFrozen(context.folders),
  );
  assert.deepEqual(manager.get(second.id).codexContext, {
    cwd: mockPath('downloads'),
    summary: '영상 조회',
    files: [video],
    folders: [],
  });
  assert.equal(reports.length, 2);
  assert.ok(reports.every((report) => !('codexContext' in report)));
  assert.doesNotMatch(JSON.stringify(reports), /mock-desktop|movie\.mp4|수정일 순/);
});

test('후속 작업은 GPT에 요약만 보내고 Codex에는 선택한 작업의 결과와 경로만 전달한다', async (t) => {
  const { manager, options, reports } = codexSession();
  const first = decide(manager, '자료 폴더 확인', 'new', null);
  const second = decide(manager, '영상 폴더 확인', 'new', null);
  manager.startExecution(first.id, options.signal);
  manager.startExecution(second.id, options.signal);
  const pdf = manager.update(first.id, {
    status: 'completed',
    result: '상세 결과 원문',
    codexContext: {
      cwd: mockPath('desktop'),
      summary: 'PDF 3개를 수정일 순으로 확인',
      files: ['Z.pdf', '상반기/A.pdf', '하반기/A.pdf'].map((file) =>
        resolve(mockPath('desktop'), 'private', file),
      ),
      folders: [resolve(mockPath('desktop'), 'private')],
    },
  });
  const video = manager.update(second.id, {
    status: 'completed',
    result: '영상 목록',
    codexContext: {
      cwd: 'mock-downloads',
      summary: '영상 2개 확인',
      files: ['B.mp4'],
      folders: [],
    },
  });
  const next = manager.create('next', '그중 두 번째 PDF 분석해 줘');
  const create = (body) => {
    assert.ok(body.text.format.schema.properties.intent.enum.includes('followUp'));
    const { tasks } = JSON.parse(body.input);
    assert.deepEqual(
      tasks.map((item) => item.resultSummary),
      ['PDF 3개를 수정일 순으로 확인', '영상 2개 확인'],
    );
    assert.doesNotMatch(
      body.input,
      /codexContext|mock-desktop|mock-downloads|A\.pdf|B\.mp4|private|상세 결과 원문/,
    );
    return response({
      ...correction,
      intent: 'followUp',
      executor: 'codex',
      targetTaskNumber: first.number,
      summary: '수정일 순으로 두 번째 PDF 분석',
    });
  };
  const task = await analyzeTask({ responses: { create } }, manager, next.id, options.signal);
  assert.equal(task.status, 'analyzed');
  assert.equal(task.analysis.targetTaskNumber, first.number);
  assert.equal(
    taskLabel({ ...task, selectedExecutor: task.analysis.executor }),
    '후속 작업 · 위임 #1 참조 · Codex 선택 · 실행 전',
  );
  const run = t.mock.fn(async () => codexResponse('두 번째 PDF의 분석 결과'));
  const started = startCodexTask(manager, task, options, run);
  assert.equal(started.status, 'running');
  assert.equal(started.instruction, task.analysis.summary);
  assert.equal(taskLabel(codexReport(started)), '후속 작업 · 위임 #1 참조 · Codex 실행 중');
  assert.equal(startCodexTask(manager, task, options, run), undefined);
  await new Promise(setImmediate);
  assert.equal(run.mock.callCount(), 1);
  const [, input] = run.mock.calls[0].arguments;
  assert.equal(input.cwd, mockPath('desktop'));
  const reference = JSON.parse(input.instruction.split('\n').find((line) => line.startsWith('{')));
  assert.deepEqual(reference, {
    number: first.number,
    request: pdf.instruction,
    result: pdf.result,
    context: pdf.codexContext,
  });
  assert.ok(input.instruction.endsWith(task.analysis.summary));
  assert.doesNotMatch(input.instruction, /mock-downloads|B\.mp4|영상 목록/);
  assert.equal(manager.get(task.id).result, '두 번째 PDF의 분석 결과');
  assert.equal(manager.get(task.id).codexContext.cwd, mockPath('desktop'));
  assert.equal(
    taskLabel(reports[0]),
    '후속 작업 · 위임 #1 참조 · Codex 완료 · 두 번째 PDF의 분석 결과',
  );
  assert.doesNotMatch(JSON.stringify(reports), /상세 결과 원문|mock-desktop|private|A\.pdf/);
  assert.equal(manager.get(first.id), pdf);
  assert.equal(manager.get(second.id), video);
});

test('대기열의 후속 작업도 새 저장 위치와 새 승인 요청을 사용한다', async (t) => {
  const { manager, options, reports } = codexSession();
  const source = decide(manager, '자료 목록 확인', 'new', null);
  manager.startExecution(source.id, options.signal);
  const original = manager.update(source.id, {
    status: 'completed',
    result: '목록 상세 정보',
    codexContext: {
      cwd: mockPath('desktop'),
      summary: '자료 1개',
      files: ['자료.pdf'],
      folders: [],
    },
  });
  const busy = Promise.withResolvers();
  for (const request of ['별도 작업 A', '별도 작업 B']) {
    startCodexTask(manager, decide(manager, request, 'new', null), options, () => busy.promise);
  }
  const next = requestAt(
    manager,
    '그 목록을 다운로드 폴더에 저장해 줘',
    'downloads',
    source.number,
  );
  const ask = t.mock.fn(async () => 'decline');
  const run = t.mock.fn(async (_, input, signal) => {
    const answer = await input.askApproval(
      { kind: 'files', details: '목록 저장', cancelOnDecline: true },
      signal,
    );
    return answer === 'cancel' ? { status: 'cancelled' } : codexResponse('저장됨');
  });
  const queued = startCodexTask(manager, next, options, run, ask);
  assert.equal(queued.status, 'queued');
  assert.equal(run.mock.callCount(), 0);
  busy.resolve(codexResponse('별도 작업 완료'));
  await new Promise(setImmediate);
  const [, input] = run.mock.calls[0].arguments;
  assert.equal(input.cwd, mockPath('downloads'));
  assert.match(input.instruction, /목록 상세 정보/);
  assert.doesNotMatch(input.instruction, /별도 작업/);
  assert.equal(ask.mock.callCount(), 1);
  assert.equal(ask.mock.calls[0].arguments[0].taskNumber, next.number);
  assert.deepEqual(
    reports.filter((item) => item.id === next.id).map((item) => item.status),
    ['running', 'awaitingApproval', 'cancelled'],
  );
  assert.equal(manager.get(source.id), original);
});

test('후속 작업의 대상이 모호하면 되묻고 답변이 가리킨 결과와 확인 질문을 구분한다', async () => {
  const { manager, options } = codexSession();
  const source = decide(manager, '문서 확인', 'new', null);
  manager.startExecution(source.id, options.signal);
  const completed = manager.update(source.id, {
    status: 'completed',
    result: '문서 조회 완료',
    codexContext: {
      cwd: 'mock-desktop',
      summary: 'C:\\private\\문서 조회',
      files: [],
      folders: [],
    },
  });
  const waiting = decide(manager, '그거 정리해 줘', 'unknown', null, '문서 조회 결과 말하는 거야?');
  const reply = manager.create('reply', '응');
  const create = (body) => {
    assert.equal(JSON.parse(body.input).lastQuestionNumber, waiting.number);
    assert.doesNotMatch(body.input, /private/);
    return response({
      ...correction,
      intent: 'followUp',
      answerTo: waiting.number,
      targetTaskNumber: source.number,
      summary: '문서 조회 결과를 요약한다.',
      executor: 'llm',
    });
  };
  const task = await analyzeTask(
    { responses: { create } },
    manager,
    reply.id,
    options.signal,
    waiting.id,
  );
  assert.equal(task.status, 'analyzed');
  assert.equal(task.analysis.executor, 'llm');
  assert.equal(task.analysis.targetTaskNumber, source.number);
  assert.equal(manager.get(source.id), completed);
  assert.deepEqual(manager.get(waiting.id).changedBy, { number: task.number, intent: 'clarify' });
});

test('실행 중인 작업, 상태 조회, 확인 대기, 잘못된 번호를 후속 작업 대상으로 삼지 않는다', async () => {
  const { manager, options } = codexSession();
  const first = decide(manager, '문서 검색', 'new', null);
  const running = manager.startExecution(first.id, options.signal);
  const status = decide(manager, '진행 중이야?', 'status', first.number);
  const waiting = decide(manager, '목록 보여줘', 'unknown', null, '어떤 목록이야?');
  for (const targetTaskNumber of [first.number, status.number, waiting.number, null, 999]) {
    const next = manager.create(crypto.randomUUID(), '그 결과를 분석해 줘');
    const create = () => response({ ...correction, intent: 'followUp', targetTaskNumber });
    const task = await analyzeTask({ responses: { create } }, manager, next.id, options.signal);
    assert.equal(task.status, 'clarifying');
    assert.match(task.question, /어떤 작업 결과/);
  }
  assert.equal(running.signal.aborted, false);
  assert.equal(manager.get(first.id), running.task);
  assert.equal(manager.get(status.id), status);
  assert.equal(manager.get(waiting.id), waiting);
});

test('후속 요청을 분석하는 동안 처음 완료된 결과는 자동으로 연결하지 않는다', async () => {
  const { manager, options } = codexSession();
  const source = decide(manager, '목록 검색', 'new', null);
  manager.startExecution(source.id, options.signal);
  const next = manager.create('next', '거기서 두 번째 항목 열어 줘');
  const create = () => {
    manager.update(source.id, { status: 'completed', result: '목록 확인 완료' });
    return response({
      ...correction,
      intent: 'followUp',
      executor: 'computerUse',
      screenMode: 'actions',
    });
  };
  const task = await analyzeTask({ responses: { create } }, manager, next.id, options.signal);
  assert.equal(task.status, 'clarifying');
  assert.equal(task.analysis.targetTaskNumber, null);
  assert.equal(manager.get(source.id).status, 'completed');
});

test('잘못된 경로는 건너뛰고 긴 목록과 요약은 제한해도 원래 결과는 유지한다', async () => {
  const { manager, options } = codexSession();
  const task = decide(manager, '문서 확인', 'new', null);
  const files = Array.from({ length: 25 }, (_, index) => `문서${index}.pdf`);
  startCodexTask(manager, task, options, async () =>
    codexResponse('문서 25개', null, {
      summary: '가'.repeat(250),
      files,
      folders: [null, '', '잘못된\n경로', 'https://example.com', '자료', './자료'],
    }),
  );
  await new Promise(setImmediate);
  const { result, codexContext } = manager.get(task.id);
  assert.equal(result, '문서 25개');
  assert.equal(codexContext.summary.length, 200);
  assert.equal(codexContext.files.length, 20);
  assert.deepEqual(codexContext.folders, [resolve(mockPath('home'), '자료')]);
});

test('후속 정보가 없는 응답은 본문에서 경로를 추측하지 않고 결과를 그대로 보관한다', async () => {
  const { manager, options } = codexSession();
  const task = decide(manager, '문서 조회', 'new', null);
  const result = '예시로 든 A.pdf 파일은 없어요.';
  startCodexTask(manager, task, options, async () => ({
    status: 'completed',
    text: JSON.stringify({ result, question: null }),
  }));
  await new Promise(setImmediate);
  assert.equal(manager.get(task.id).result, result);
  assert.deepEqual(manager.get(task.id).codexContext, {
    cwd: mockPath('home'),
    summary: '',
    files: [],
    folders: [],
  });
});

test('가능 여부, 확인 질문, 다른 도구는 Codex를 실행하지 않는다', (t) => {
  const { manager, options } = codexSession();
  const run = t.mock.fn();
  const capability = decide(manager, '조회할 수 있어?', 'capability', null);
  const question = decide(manager, '그거 찾아줘', 'unknown', null, '어떤 파일?');
  const other = manager.create('other', '글 작성');
  manager.update(other.id, { status: 'analyzing' });
  const llm = manager.applyAnalysis(other.id, {
    ...correction,
    intent: 'new',
    targetTaskNumber: null,
  });
  for (const task of [capability, question, llm]) {
    assert.equal(startCodexTask(manager, task, options, run), undefined);
    assert.equal(manager.get(task.id), task);
  }
  assert.equal(run.mock.callCount(), 0);
});

function llmRequest(manager, id) {
  const task = manager.create(id, '리만 가설을 한 문단으로 설명해 줘');
  manager.update(task.id, { status: 'analyzing' });
  return manager.applyAnalysis(task.id, {
    ...correction,
    intent: 'new',
    targetTaskNumber: null,
    summary: '리만 가설을 한 문단으로 설명',
  });
}

test('Live가 직접 답한 대화를 정정하면 위임 번호 없이도 맥락을 반영한 질문에 답한다', async (t) => {
  const { manager, options, reports } = codexSession();
  const other = decide(manager, '다른 앱 실행', 'new', null);
  manager.startExecution(other.id, options.signal);
  const conversation = [
    { speaker: '나', text: '이 캐릭터 진의 유명한 스킬이 뭐야?' },
    { speaker: 'AI', text: '궁극기가 유명해.' },
    { speaker: '나', text: '아니' },
    { speaker: 'AI', text: '응, 듣고 있어.' },
  ];
  const task = manager.create('correction', '스킨, 제일 인기 있는 스킨이 뭐냐고', conversation);
  const summary = '진의 스킨 중 가장 인기 있는 스킨을 설명한다.';
  const analyze = (body) => {
    assert.deepEqual(JSON.parse(body.input).recentConversation, conversation);
    return response({ ...correction, targetTaskNumber: null, summary });
  };
  const result = await analyzeTask(
    { responses: { create: analyze } },
    manager,
    task.id,
    options.signal,
  );
  assert.equal(result.status, 'analyzed');
  assert.equal(result.analysis.intent, 'new');
  const create = t.mock.fn(async () => ({ status: 'completed', output_text: '스킨 설명' }));
  startOrchestrator(manager, result, { ...options, openai: { responses: { create } } });
  await new Promise(setImmediate);
  assert.deepEqual(JSON.parse(create.mock.calls[0].arguments[0].input), {
    instruction: summary,
    originalRequest: task.originalRequest,
    recentConversation: conversation,
  });
  assert.equal(reports.at(-1).result, '스킨 설명');
  assert.equal(manager.get(other.id).status, 'running');
});

test('Live 대화의 꼬리 질문을 이전 작업 결과로 분류해도 대화에서 바로 이어간다', () => {
  const { manager, options } = codexSession();
  const task = manager.create('more', '그 두 번째는?', [
    { speaker: 'AI', text: '방법은 걷기와 달리기가 있어.' },
  ]);
  manager.startAnalysis(task.id, options.signal);
  const result = manager.applyAnalysis(task.id, {
    ...correction,
    intent: 'followUp',
    targetTaskNumber: null,
    summary: '방금 제시한 두 번째 방법인 달리기를 설명해 줘.',
  });
  assert.equal(result.status, 'analyzed');
  assert.equal(result.analysis.intent, 'new');
  assert.equal(manager.startExecution(task.id, options.signal).source, undefined);
});

test('완료된 LLM 답변의 정정과 보충은 원래 답변을 참조한다', () => {
  const { manager, options } = codexSession();
  const first = llmRequest(manager, 'first');
  manager.startExecution(first.id, options.signal);
  const answer = manager.update(first.id, { status: 'completed', result: '처음 답한 내용' });
  for (const intent of ['correct', 'clarify']) {
    const task = manager.create(intent, '더 쉽게 설명해 줘');
    manager.startAnalysis(task.id, options.signal);
    const result = manager.applyAnalysis(task.id, {
      ...correction,
      intent,
      summary: '처음 설명을 쉽게 고친다',
    });
    assert.equal(result.status, 'analyzed');
    assert.equal(manager.startExecution(task.id, options.signal).source, answer);
    manager.update(task.id, { status: 'completed', result: '쉽게 고친 답변' });
  }
  assert.equal(manager.get(first.id), answer);
});

test('대상 없는 정정으로 앱·파일·화면 작업을 임의로 실행하지 않는다', () => {
  const { manager, options } = codexSession();
  for (const executor of ['codex', 'computerUse']) {
    const task = manager.create(executor, '아니 그거 말고', [{ speaker: 'AI', text: '응?' }]);
    manager.startAnalysis(task.id, options.signal);
    const result = manager.applyAnalysis(task.id, {
      ...correction,
      executor,
      screenMode: executor === 'computerUse' ? 'actions' : null,
      targetTaskNumber: null,
    });
    assert.equal(result.status, 'clarifying');
    assert.equal(manager.startExecution(task.id, options.signal), undefined);
  }
});

test('LLM은 검색 없이 Luna를 한 번 호출하고 짧은 결과를 로그와 같은 위임의 Live에 전달한다', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const manager = createTaskManager();
  const session = new AbortController();
  const { feedback, sent } = mockFeedback();
  const reports = [];
  const task = llmRequest(manager, 'live-llm');
  const answer = '첫 문단\n\n두 번째 문단';
  const create = t.mock.fn(async () => ({ status: 'completed', output_text: answer }));
  const client = { responses: { create } };
  const onUpdate = (report) => {
    reports.push(report);
    feedback.onTaskUpdate(report);
  };
  feedback.trackTask(task.id, task.delegationId);
  const services = { openai: client, signal: session.signal, onUpdate };
  const execution = startOrchestrator(manager, task, services);
  assert.equal(taskLabel(execution.report), 'LLM 실행 중');
  assert.equal(getTaskPose(manager.list()), 'thinking');
  feedback.send(task.delegationId, [execution.report]);
  assert.equal(startOrchestrator(manager, task, services), undefined);
  await new Promise(setImmediate);
  assert.equal(create.mock.callCount(), 1);
  const [body, options] = create.mock.calls[0].arguments;
  assert.equal(body.model, 'gpt-6-luna');
  assert.equal(body.reasoning.effort, 'low');
  assert.equal(body.tools, undefined);
  assert.equal(body.store, false);
  assert.equal(options.maxRetries, 0);
  assert.deepEqual(JSON.parse(body.input), {
    instruction: task.analysis.summary,
    originalRequest: task.originalRequest,
  });
  assert.equal(reports.length, 1);
  assert.equal(reports[0].id, task.id);
  assert.equal(taskLabel(reports[0]), 'LLM 완료');
  assert.equal(reports[0].result, answer);
  assert.equal(manager.get(task.id).result, answer);
  assert.equal(getTaskPose(manager.list()), 'idle');
  feedback.onTaskUpdate(reports[0]); // 같은 결과가 또 도착해도 한 번만 말한다.
  t.mock.timers.tick(600);
  feedback.waitForPause();
  t.mock.timers.tick(600);
  assert.equal(sent.length, 0);
  t.mock.timers.tick(1000);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, 'session.commentary.append');
  assert.equal(sent[0].delegation_id, task.delegationId);
  assert.equal(sent[0].content, '작업 결과\n' + answer);
});

test('검색이 필요한 요청만 웹 도구를 호출하고 같은 위임의 결과와 인용을 로그에 전달한다', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const manager = createTaskManager();
  const signal = new AbortController().signal;
  const request = '최근 발표된 자료와 출처를 찾아 줘';
  const task = manager.create('web', request);
  const create = t.mock.fn(() =>
    response({
      ...correction,
      intent: 'new',
      targetTaskNumber: null,
      summary: request,
      webSearch: true,
    }),
  );
  const analyzed = await analyzeTask({ responses: { create } }, manager, task.id, signal);
  const url = 'https://example.org/news';
  const summary = '새 자료가 공개됐어.';
  const citation = {
    type: 'url_citation',
    url,
    title: '공식 발표',
    start_index: 0,
    end_index: summary.length,
  };
  const text = summary + '\n\n' + '자세한 내용이야. '.repeat(40);
  const search = t.mock.fn(async () => ({
    status: 'completed',
    output: [
      { type: 'web_search_call', status: 'completed', action: { type: 'search' } },
      { type: 'message', content: [{ type: 'output_text', text, annotations: [citation] }] },
    ],
  }));
  const done = Promise.withResolvers();
  const running = startLlmTask(
    { responses: { create: search } },
    manager,
    analyzed,
    signal,
    done.resolve,
  );
  assert.equal(taskLabel(llmReport(running)), 'LLM 웹 검색 실행 중');
  assert.equal(getTaskPose(manager.list()), 'thinking');
  const report = await done.promise;
  assert.equal(search.mock.callCount(), 1);
  const [body] = search.mock.calls[0].arguments;
  assert.equal(body.tools[0].type, 'web_search');
  assert.equal(body.tool_choice, 'required');
  assert.equal(body.max_tool_calls, 3);
  assert.deepEqual(body.include, ['web_search_call.action.sources']);
  assert.equal(report.id, task.id);
  assert.equal(taskLabel(report), 'LLM 웹 검색 완료');
  assert.equal(report.result, text);
  assert.deepEqual(report.sources, [{ url, title: '공식 발표', offsets: [summary.length] }]);
  assert.equal(manager.get(task.id).result, text);
  assert.equal(getTaskPose(manager.list()), 'idle');

  const { feedback, sent, logs } = mockFeedback();
  feedback.trackTask(task.id, task.delegationId);
  feedback.onTaskUpdate(report);
  t.mock.timers.tick(1000);
  assert.equal(sent.at(-1).content, '긴 답변 #1\n' + summary);
  assert.equal(sent.at(-1).type, 'session.commentary.append');
  assert.doesNotMatch(JSON.stringify(sent), /example\.org|공식 발표/);
  assert.ok(sent.length > 1);
  for (const event of sent.slice(0, -1)) {
    assert.equal(event.type, 'session.thinking.append');
    assert.equal(event.delegation_id, task.delegationId);
    assert.match(event.content, /자세한 내용/);
    assert.equal(
      feedback.handle({ type: 'session.thinking.appended', client_event_id: event.event_id }),
      true,
    );
  }
  assert.equal(logs.length, 0);
  feedback.handle({ type: 'session.commentary.appended', client_event_id: sent.at(-1).event_id });
  assert.deepEqual(logs, ['작업 위임 #1 · 결과 안내 전달']);
  assert.equal(feedback.latestQuestion(), undefined);
});

test('긴 본문은 이모지까지 빠짐없이 500토큰 이내의 무음 자료로 나누고 오류도 해당 위임에서 처리한다', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { feedback, sent, logs } = mockFeedback();
  const details = '근거 하나. '.repeat(55) + '📚'.repeat(530) + ' 마지막 근거야.';
  const result = '핵심이야.\n\n' + details;
  const report = llmReport({ id: 'a', number: 3, status: 'completed', result });
  feedback.trackTask('a', 'live-a');
  feedback.onTaskUpdate(report);
  t.mock.timers.tick(2000);
  assert.ok(sent.length >= 3);
  assert.equal(sent.filter((event) => event.type === 'session.commentary.append').length, 1);
  assert.ok(
    sent.every((event) => event.delegation_id === 'live-a' && countTokens(event.content) <= 500),
  );
  const original = sent
    .slice(0, -1)
    .map((event) => event.content.split('\n').slice(1).join('\n'))
    .join('');
  assert.equal(original, details);
  assert.equal(
    feedback.handle({
      type: 'error',
      error: { client_event_id: sent[0].event_id, code: 'content_too_long' },
    }),
    true,
  );
  assert.equal(logs.length, 1);
  assert.match(logs[0], /세부 내용.*실패/);
  assert.doesNotMatch(logs[0], /근거/);
  assert.equal(sent.at(-1).content, '긴 답변 #3\n핵심이야.');
});

test('요약 문단이 없는 긴 목록은 첫 항목의 이름까지 남기고 긴 문장은 나머지를 참고 자료로 보낸다', () => {
  const list = '1. 첫 번째 주제\n' + '다음 항목\n'.repeat(50) + '마지막 항목';
  const report = (result) => llmReport({ number: 1, status: 'completed', result }).liveResult;
  const { content, details } = report(list);
  assert.equal(content, '긴 답변 #1\n1. 첫 번째 주제');
  assert.match(details.at(-1), /마지막 항목/);
  const sentence = report('한 문장으로 계속 '.repeat(60) + '이어지는 결론이야.');
  assert.ok(sentence.content.length < 220);
  assert.match(sentence.details.at(-1), /이어지는 결론이야/);
});

test('LLM 세부 내용의 로컬 경로는 무음 자료에도 포함하지 않고 중단한 세션은 전송하지 않는다', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { feedback, sent } = mockFeedback();
  const result = '핵심이야.\n\n' + '상세 설명. '.repeat(45);
  const task = { id: 'a', number: 1, status: 'completed', result };
  const sensitive = llmReport({ ...task, result: result + 'C:\\private\\문서.txt' });
  assert.deepEqual(sensitive.liveResult, {
    content: '작업 결과는 이벤트 로그에서 확인할 수 있어요.',
  });
  feedback.trackTask('a', 'live-a');
  feedback.onTaskUpdate(llmReport(task));
  feedback.stop();
  t.mock.timers.tick(1000);
  assert.equal(sent.length, 0);
});

test('추가 설명이 다시 위임되면 선택한 LLM의 본문만 참고하고 같은 검색을 반복하지 않는다', async (t) => {
  const manager = createTaskManager();
  const signal = new AbortController().signal;
  for (const result of ['첫째, A. 둘째, B의 근거.', '다른 작업']) {
    const source = llmRequest(manager, result);
    manager.startExecution(source.id, signal);
    manager.update(source.id, { status: 'completed', result });
  }
  const task = manager.create('more', '첫 번째 답변에서 두 번째 내용 더 알려줘.');
  const analysis = {
    ...correction,
    intent: 'followUp',
    targetTaskNumber: 1,
    summary: task.originalRequest,
  };
  const analyzed = await analyzeTask(
    { responses: { create: () => response(analysis) } },
    manager,
    task.id,
    signal,
  );
  const create = t.mock.fn(async () => ({
    status: 'completed',
    output_text: 'B의 근거를 풀어서 설명할게.',
  }));
  const done = Promise.withResolvers();
  startLlmTask({ responses: { create } }, manager, analyzed, signal, done.resolve);
  const report = await done.promise;
  assert.equal(create.mock.callCount(), 1);
  const [body] = create.mock.calls[0].arguments;
  assert.equal(body.tools, undefined);
  assert.equal(JSON.parse(body.input).previousAnswer, '첫째, A. 둘째, B의 근거.');
  assert.doesNotMatch(body.input, /다른 작업/);
  assert.equal(report.sourceTaskNumber, 1);
  assert.match(report.liveResult.content, /B의 근거/);
});

test('LLM은 Codex와 함께 실행해도 타이핑을 유지하고 세션 종료 후 답변은 버린다', async (t) => {
  const { manager, session, options, reports } = codexSession();
  const pending = Promise.withResolvers();
  const create = t.mock.fn(() => pending.promise);
  const start = (task) =>
    startLlmTask({ responses: { create } }, manager, task, session.signal, options.onUpdate);
  const codex = decide(manager, '파일 확인', 'new', null);
  assert.equal(start(codex), undefined);
  manager.startExecution(codex.id, session.signal);
  const running = start(llmRequest(manager, 'first'));
  assert.equal(getTaskPose(manager.list()), 'focus');
  assert.equal(start(llmRequest(manager, 'second')).status, 'failed');
  await new Promise(setImmediate);
  assert.equal(create.mock.callCount(), 1);
  session.abort();
  assert.equal(create.mock.calls[0].arguments[1].signal.aborted, true);
  pending.resolve({ status: 'completed', output_text: '늦은 답변' });
  await new Promise(setImmediate);
  assert.equal(manager.get(running.id).status, 'cancelled');
  assert.deepEqual(reports.map(taskLabel), ['LLM 작업 취소']);
});

test('LLM의 빈 답변, 불완전한 출력, 요청 오류는 원문을 노출하지 않고 실패로 표시한다', async () => {
  const { manager, session, options, reports } = codexSession();
  for (const create of [
    () => ({ status: 'completed', output_text: '  ' }),
    () => ({ status: 'incomplete', output_text: '미완성 원문' }),
    () => {
      throw Object.assign(new Error('오류 원문'), { status: 429 });
    },
  ]) {
    const task = llmRequest(manager, String(reports.length));
    startLlmTask({ responses: { create } }, manager, task, session.signal, options.onUpdate);
    await new Promise(setImmediate);
    const report = reports.at(-1);
    assert.equal(report.id, task.id);
    assert.equal(report.status, 'failed');
    assert.match(taskLabel(report), /LLM 실행 실패/);
    assert.doesNotMatch(JSON.stringify(report), /원문/);
  }
  assert.match(reports.at(-1).error, /사용 한도/);
});

test('항상 허용은 Codex 승인마다 적용하고 끄면 같은 작업의 다음 요청부터 다시 묻는다', async (t) => {
  assert.equal(isAlwaysAllowed(), false);
  t.after(() => setAlwaysAllow(false));
  const { manager, options, reports } = codexSession();
  const task = decide(manager, '자료 정리', 'new', null);
  const ask = t.mock.fn(async () => 'decline');
  const decisions = [];
  const run = async (_, input, signal) => {
    for (const kind of ['command', 'files', 'network', 'permissions']) {
      decisions.push(await input.askApproval({ kind, details: '작업' }, signal));
    }
    setAlwaysAllow(false);
    return codexResponse(
      await input.askApproval({ kind: 'command', details: '다음 명령' }, signal),
    );
  };
  setAlwaysAllow(true);
  startCodexTask(manager, task, options, run, ask);
  await new Promise(setImmediate);
  assert.deepEqual(decisions, ['accept', 'accept', 'accept', 'accept']);
  assert.equal(ask.mock.callCount(), 1);
  assert.equal(ask.mock.calls[0].arguments[0].details, '다음 명령');
  assert.deepEqual(
    reports.map(({ status }) => status),
    ['awaitingApproval', 'running', 'completed'],
  );
  assert.equal(manager.get(task.id).result, 'decline');
});

test('승인 대기 두 건은 각각 실행 자리를 유지하고 자기 창의 응답만 받는다', async (t) => {
  const { manager, options, reports } = codexSession();
  const approvals = [Promise.withResolvers(), Promise.withResolvers()];
  const ask = ({ taskNumber }) => approvals[taskNumber - 1].promise;
  const run = async (_, input, signal) => {
    assert.equal(input.cwd, mockPath('home'));
    const decision = await input.askApproval({ kind: 'command', details: '조회' }, signal);
    return codexResponse(decision);
  };
  const first = decide(manager, '프로젝트 파일 확인', 'new', null);
  const second = decide(manager, '문서 목록 확인', 'new', null);
  const third = decide(manager, '그림 목록 확인', 'new', null);
  startCodexTask(manager, first, options, run, ask);
  startCodexTask(manager, second, options, run, ask);
  const queued = startCodexTask(manager, third, options, async () => codexResponse('그림 3개'));
  assert.equal(taskLabel(codexReport(queued)), 'Codex 실행 대기 중');
  await new Promise(setImmediate);
  assert.deepEqual(reports.map(taskLabel), ['Codex 승인 대기 중', 'Codex 승인 대기 중']);
  assert.equal(
    decide(manager, '진행 상황', 'status', null).result,
    '승인 대기 중 2건 · 실행 대기 중 1건',
  );
  assert.equal(decide(manager, '3번 상태', 'status', 3).result, '위임 #3 · 실행 대기 중');
  approvals[1].resolve('decline');
  await new Promise(setImmediate);
  assert.equal(manager.get(first.id).status, 'awaitingApproval');
  assert.equal(manager.get(second.id).result, 'decline');
  assert.equal(manager.get(third.id).result, '그림 3개');
  approvals[0].resolve('accept');
  await new Promise(setImmediate);
  assert.equal(manager.get(first.id).result, 'accept');
});

function queuedSession() {
  const session = codexSession();
  const starts = [];
  function submit(task) {
    const end = Promise.withResolvers();
    const state = startCodexTask(session.manager, task, session.options, () => {
      starts.push(task.number);
      return end.promise;
    });
    return { ...state, end };
  }
  const tasks = ['A', 'B', 'C', 'D'].map((name) =>
    submit(decide(session.manager, name, 'new', null)),
  );
  return { ...session, tasks, starts, submit };
}

test('두 건씩 실행하고 먼저 빈 자리부터 대기 순서대로 시작해 원래 위임으로 결과를 전한다', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const {
    tasks: [a, b, c, d],
    starts,
    reports,
    manager,
  } = queuedSession();
  const { feedback, sent } = mockFeedback();
  feedback.trackTask(c.id, c.delegationId);
  feedback.send(c.delegationId, [codexReport(c)]);
  await new Promise(setImmediate);
  assert.deepEqual(starts, [1, 2]);
  assert.equal(d.status, 'queued');
  assert.equal(decide(manager, '상태', 'status', null).result, '실행 중 2건 · 실행 대기 중 2건');
  b.end.resolve(codexResponse('B 완료'));
  await new Promise(setImmediate);
  assert.deepEqual(starts, [1, 2, 3]);
  assert.equal(manager.get(d.id).status, 'queued');
  a.end.reject(new Error('실행 실패'));
  await new Promise(setImmediate);
  assert.deepEqual(starts, [1, 2, 3, 4]);
  assert.equal(manager.get(a.id).status, 'failed');
  c.end.resolve(codexResponse('C 완료'));
  d.end.resolve(codexResponse('D 완료'));
  await new Promise(setImmediate);
  for (const report of reports) feedback.onTaskUpdate(report);
  t.mock.timers.tick(1000);
  assert.deepEqual(reports.filter((r) => r.id === c.id).map(taskLabel), [
    'Codex 실행 중',
    'Codex 완료 · C 완료',
  ]);
  assert.deepEqual(
    sent.map((event) => event.delegation_id),
    [c.delegationId],
  );
});

test('대기 중 취소·정정된 요청은 건너뛰고 실행 중 취소는 서버 종료까지 기다린다', async () => {
  const {
    tasks: [a, b, c, d],
    manager,
    submit,
    starts,
  } = queuedSession();
  await new Promise(setImmediate);
  decide(manager, 'C 취소', 'cancel', c.number);
  const replacement = submit(decide(manager, 'D 대신 E', 'correct', d.number));
  decide(manager, 'A 취소', 'cancel', a.number);
  assert.equal(replacement.status, 'queued');
  assert.deepEqual(starts, [1, 2]);
  a.end.resolve(codexResponse('늦은 응답'));
  await new Promise(setImmediate);
  assert.deepEqual(starts, [1, 2, replacement.number]);
  for (const task of [a, c, d]) assert.equal(manager.get(task.id).status, 'cancelled');
  b.end.resolve({ status: 'cancelled' });
  replacement.end.resolve(codexResponse('E 완료'));
  await new Promise(setImmediate);
});

test('라이브 종료 시 대기열을 비우고 재연결해도 종료 중인 서버를 포함해 두 개만 실행한다', async () => {
  const {
    tasks: [a, b, c, d],
    session,
    reports,
    starts,
  } = queuedSession();
  await new Promise(setImmediate);
  session.abort();
  assert.deepEqual(
    reports.map(({ id, status }) => [id, status]),
    [
      [c.id, 'cancelled'],
      [d.id, 'cancelled'],
    ],
  );
  const next = codexSession();
  const task = decide(next.manager, '새 세션 작업', 'new', null);
  const queued = startCodexTask(next.manager, task, next.options, async () =>
    codexResponse('새 결과'),
  );
  assert.equal(queued.status, 'queued');
  a.end.resolve({ status: 'cancelled' });
  b.end.resolve({ status: 'cancelled' });
  await new Promise(setImmediate);
  assert.deepEqual(starts, [1, 2]);
  assert.equal(next.manager.get(task.id).result, '새 결과');
});

test('세션 종료나 대체 후 도착한 Codex 응답은 완료로 기록하지 않는다', async () => {
  for (const disconnect of [true, false]) {
    const { manager, session, options, reports } = codexSession();
    const task = decide(manager, '문서 확인', 'new', null);
    const pending = Promise.withResolvers();
    let worker;
    startCodexTask(manager, task, options, (_, input, signal) => {
      worker = signal;
      return pending.promise;
    });
    await new Promise(setImmediate);
    if (disconnect) session.abort();
    else decide(manager, '다른 문서 확인', 'correct', task.number);
    assert.equal(worker.aborted, true);
    pending.resolve(
      codexResponse('늦은 응답', null, { summary: '늦은 응답', files: ['A.pdf'], folders: [] }),
    );
    await new Promise(setImmediate);
    assert.equal(manager.get(task.id).status, 'cancelled');
    assert.equal(manager.get(task.id).result, undefined);
    assert.equal(manager.get(task.id).codexContext, undefined);
    assert.deepEqual(reports.map(taskLabel), disconnect ? ['Codex 작업 취소'] : []);
  }
});

test('Codex 로그인 실패와 예외에는 안전한 오류만 표시한다', async () => {
  for (const status of ['signedOut', 'timeout', 'approvalRequired', 'exception']) {
    const { manager, options, reports } = codexSession();
    const task = decide(manager, '문서 확인', 'new', null);
    startCodexTask(manager, task, options, async () => {
      if (status === 'exception') throw new Error('원본 오류');
      return { status };
    });
    await new Promise(setImmediate);
    assert.equal(manager.get(task.id).status, 'failed');
    assert.match(taskLabel(reports[0]), /Codex 실행 실패/);
    assert.doesNotMatch(taskLabel(reports[0]), /원본 오류|undefined/);
  }
});

test('취소는 지정한 작업만 중단하고 늦은 결과나 중복 요청은 무시한다', () => {
  const manager = createTaskManager();
  const first = decide(manager, '문서 정리', 'new', null);
  manager.update(first.id, { status: 'running', ...plan });
  const second = decide(manager, '폴더 검색', 'new', null);
  const cancel = decide(manager, '첫 번째 작업 취소해', 'cancel', first.number);
  assert.equal(cancel.status, 'completed');
  assert.equal(manager.get(first.id).status, 'cancelled');
  assert.deepEqual(manager.get(first.id).changedBy, { number: cancel.number, intent: 'cancel' });
  assert.equal(manager.get(second.id), second);
  assert.equal(manager.update(first.id, { status: 'completed', result: '늦은 결과' }), undefined);
  assert.equal(manager.applyAnalysis(cancel.id, cancel.analysis), undefined);
});

test('조건을 보충할 때 기존 승인과 실행 계획을 승계하지 않는다', () => {
  const manager = createTaskManager();
  const first = decide(manager, 'PDF 개수 조회', 'new', null);
  manager.update(first.id, { status: 'awaitingApproval', ...plan });
  const next = decide(manager, '다운로드 폴더에서 PDF와 TXT 개수 조회', 'clarify', first.number);
  assert.equal(manager.get(first.id).changedBy.intent, 'clarify');
  assert.equal(manager.update(first.id, { status: 'running', ...plan }), undefined);
  assert.equal(next.status, 'analyzed');
  assert.equal(next.executor, undefined);
  assert.equal(next.instruction, undefined);
  assert.equal(next.analysis.targetTaskNumber, first.number);
});

test('끝난 조회의 폴더명을 정정하면 다른 작업과 이전 결과를 유지하고 새 번호로 실행한다', async (t) => {
  const { manager, options } = codexSession();
  const first = decide(manager, '바탕화면 A 폴더에 PDF가 있어?', 'new', null);
  manager.startExecution(first.id, options.signal);
  const original = manager.update(first.id, { status: 'completed', result: 'A 폴더를 못 찾았어.' });
  const other = decide(manager, '영상 개수 확인', 'new', null);
  manager.startExecution(other.id, options.signal);
  const video = manager.update(other.id, { status: 'completed', result: '영상 3개' });

  const task = manager.create('fix', 'A가 아니라 B야');
  const summary = '바탕화면 B 폴더에 PDF가 있는지 확인한다.';
  const create = () =>
    response({ ...correction, executor: 'codex', workingDirectory: 'desktop', summary });
  const corrected = await analyzeTask({ responses: { create } }, manager, task.id, options.signal);
  const result = Promise.withResolvers();
  const run = t.mock.fn(() => result.promise);
  const started = startCodexTask(manager, corrected, options, run);
  assert.equal(started?.status, 'running');
  assert.equal(started.instruction, summary);
  await new Promise(setImmediate);
  assert.equal(run.mock.calls[0].arguments[1].cwd, mockPath('desktop'));
  assert.equal(run.mock.callCount(), 1);

  const status = manager.create('status', '지금 진행 중이야?');
  const answer = await analyzeTask(null, manager, status.id, options.signal);
  assert.equal(answer.result, '위임 #3 · 실행 중');
  result.resolve(codexResponse('PDF 2개'));
  await new Promise(setImmediate);
  assert.equal(manager.get(task.id).result, 'PDF 2개');
  assert.equal(manager.get(first.id), original);
  assert.equal(manager.get(other.id), video);
});

test('실패한 Codex 작업은 정정할 수 있고 취소된 작업은 정정으로 재개하지 않는다', () => {
  const { manager, options } = codexSession();
  const first = decide(manager, 'A 폴더 조회', 'new', null);
  manager.startExecution(first.id, options.signal);
  const failed = manager.update(first.id, { status: 'failed', error: '시간 초과' });
  const corrected = decide(manager, 'B 폴더 조회', 'correct', first.number);
  assert.equal(corrected.status, 'analyzed');
  assert.equal(manager.get(first.id), failed);
  manager.startExecution(corrected.id, options.signal);
  decide(manager, '조회 취소', 'cancel', corrected.number);
  assert.equal(decide(manager, 'C 폴더 조회', 'correct', corrected.number).status, 'clarifying');
  assert.equal(manager.get(corrected.id).status, 'cancelled');
});

test('실패한 화면 작업은 새 조건으로 정정하거나 보충할 수 있고 확인 질문과 원본 번호를 구분한다', () => {
  const manager = createTaskManager();
  const signal = new AbortController().signal;
  const screen = {
    ...correction,
    executor: 'computerUse',
    screenMode: 'navigate',
    summary: '목록에서 A 찾기',
  };
  const apply = (analysis) => {
    const task = manager.create(crypto.randomUUID(), analysis.summary);
    manager.startAnalysis(task.id, signal);
    return manager.applyAnalysis(task.id, analysis);
  };
  const first = apply({ ...screen, intent: 'new', targetTaskNumber: null });
  manager.startExecution(first.id, signal);
  const failed = manager.update(first.id, { status: 'failed', error: '대상 없음' });
  for (const intent of ['correct', 'clarify']) {
    const next = apply({ ...screen, intent, summary: '목록에서 B 찾기' });
    assert.equal(next.status, 'analyzed');
    assert.equal(next.analysis.summary, '목록에서 B 찾기');
  }
  const waiting = decide(manager, '다시 봐 줘', 'unknown', null, '어느 작업을 말해?');
  const retry = apply({
    ...screen,
    intent: 'retry',
    summary: '첫 번째 거',
    answerTo: waiting.number,
  });
  assert.equal(retry.status, 'analyzed');
  assert.equal(retry.analysis.summary, screen.summary);
  assert.equal(manager.get(waiting.id).status, 'cancelled');
  assert.equal(manager.get(first.id), failed);
});

test('앱 실행 재시도로 일반 Codex 작업을 반복하지 않는다', () => {
  const { manager, options } = codexSession();
  const first = decide(manager, '문서 수정', 'new', null);
  manager.startExecution(first.id, options.signal);
  manager.update(first.id, { status: 'failed', error: '문서 수정 실패' });
  const task = manager.create('retry', '다시 해 줘');
  manager.startAnalysis(task.id, options.signal);
  const result = manager.applyAnalysis(task.id, {
    ...correction,
    intent: 'retry',
    executor: 'codex',
    summary: '문서 수정 재시도',
  });
  assert.equal(result.status, 'clarifying');
  assert.equal(manager.startExecution(task.id, options.signal), undefined);
});

test('화면 재시도는 일반 파일 작업이나 미완료 작업을 임의 선택하지 않는다', () => {
  const manager = createTaskManager();
  const signal = new AbortController().signal;
  const attempt = (targetTaskNumber, intent = 'retry') => {
    const task = manager.create(crypto.randomUUID(), '다시 봐 줘');
    manager.startAnalysis(task.id, signal);
    return manager.applyAnalysis(task.id, {
      ...correction,
      executor: 'computerUse',
      screenMode: 'navigate',
      targetTaskNumber,
      intent,
    });
  };
  const other = decide(manager, '파일 확인', 'new', null);
  manager.startExecution(other.id, signal);
  manager.update(other.id, { status: 'failed', error: '실패' });
  const cancelled = attempt(null, 'new');
  manager.update(cancelled.id, { status: 'cancelled' });
  const active = attempt(null, 'new');
  manager.startExecution(active.id, signal);
  for (const number of [null, 999, other.number, cancelled.number, active.number]) {
    const retry = attempt(number);
    assert.equal(retry.status, 'clarifying');
    assert.equal(manager.startExecution(retry.id, signal), undefined);
  }
  assert.equal(manager.get(active.id).status, 'running');
  manager.update(active.id, { status: 'completed', result: '완료' });
  assert.equal(attempt(active.number).status, 'clarifying');
});

test('분석 실패 후 상태를 물어본 다음 재시도하면 원래 요청에서 화면 작업을 다시 판단한다', async () => {
  for (const reference of [1, 2, null]) {
    const manager = createTaskManager();
    const signal = new AbortController().signal;
    const first = manager.create('first', '지금 크롬 창의 검색창에 달을 입력해 줘');
    const failed = await analyzeTask(
      { responses: { create: () => response({}) } },
      manager,
      first.id,
      signal,
    );
    assert.equal(failed.status, 'failed');
    assert.equal(failed.analysis, undefined);
    const { feedback, sent } = mockFeedback();
    feedback.send('first', [managerReport(failed)]);
    assert.equal(sent[0].content, `요청 분석 실패 · 실행 전\n${failed.error}`);
    const check = manager.create('check', '하고 있는 거야');
    const status = await analyzeTask(null, manager, check.id, signal);
    assert.equal(status.analysis.targetTaskNumber, first.number);
    const retry = manager.create('retry', '그러니까 해보라고');
    const create = (body) => {
      assert.equal(JSON.parse(body.input).tasks[0].request, first.originalRequest);
      return response({
        ...correction,
        intent: 'retry',
        targetTaskNumber: reference,
        executor: 'computerUse',
        screenMode: 'actions',
        summary: first.originalRequest,
        targetApp: '크롬',
        targetAppName: 'Google Chrome',
      });
    };
    const result = await analyzeTask({ responses: { create } }, manager, retry.id, signal);
    assert.equal(result.status, 'analyzed');
    assert.equal(result.analysis.targetTaskNumber, first.number);
    const started = manager.startExecution(retry.id, signal);
    assert.equal(started.source, failed);
    assert.equal(started.task.instruction, first.originalRequest);
    assert.equal(started.task.analysis.screenMode, 'actions');
  }
});

test('원래 분석이 없으면 재시도에서도 사용자가 말하지 않은 앱을 추가할 수 없다', async () => {
  const manager = createTaskManager();
  const signal = new AbortController().signal;
  const first = manager.create('first', '메모장 열어 줘');
  manager.startAnalysis(first.id, signal);
  manager.update(first.id, { status: 'failed', error: '분석 실패' });
  const retry = manager.create('retry', '다시 해 줘');
  const create = () =>
    response({
      ...correction,
      intent: 'retry',
      targetTaskNumber: first.number,
      executor: 'computerUse',
      screenMode: 'navigate',
      summary: '크롬 열기',
      targetApp: '크롬',
      targetAppName: 'Google Chrome',
      windowAction: 'show',
    });
  assert.equal(
    (await analyzeTask({ responses: { create } }, manager, retry.id, signal)).status,
    'clarifying',
  );
  assert.equal(manager.startExecution(retry.id, signal), undefined);
});

test('화면 작업 재시도는 요청 당시의 실패만 참조하고 늦게 분석된 중복 요청을 건너뛴다', async () => {
  const manager = createTaskManager();
  const signal = new AbortController().signal;
  const screen = {
    ...correction,
    executor: 'computerUse',
    screenMode: 'navigate',
    summary: '목록 찾기',
  };
  const first = manager.create('first', screen.summary);
  manager.startAnalysis(first.id, signal);
  manager.applyAnalysis(first.id, { ...screen, intent: 'new', targetTaskNumber: null });
  manager.startExecution(first.id, signal);
  const retry = { ...screen, intent: 'retry', targetTaskNumber: first.number };
  const duringRun = manager.create('during', '다시 확인해 줘');
  const create = () => {
    manager.update(first.id, { status: 'failed', error: '대상을 찾지 못했어요' });
    return response(retry);
  };
  const early = await analyzeTask({ responses: { create } }, manager, duringRun.id, signal);
  assert.equal(early.status, 'clarifying');

  const earlier = manager.create('earlier', '다시 해 줘');
  const latest = manager.create('latest', '지금 다시 봐 줘');
  manager.startAnalysis(earlier.id, signal);
  manager.startAnalysis(latest.id, signal);
  manager.applyAnalysis(latest.id, retry);
  const stale = manager.applyAnalysis(earlier.id, retry);
  assert.equal(stale.status, 'cancelled');
  assert.deepEqual(stale.changedBy, { number: latest.number, intent: 'retry' });
  assert.equal(manager.startExecution(stale.id, signal), undefined);
});

test('끝난 조회를 연달아 정정할 때 뒤늦게 분석된 이전 정정은 실행하지 않는다', () => {
  const { manager, options } = codexSession();
  const first = decide(manager, 'A 폴더 조회', 'new', null);
  manager.startExecution(first.id, options.signal);
  manager.update(first.id, { status: 'completed', result: '폴더 없음' });
  const earlier = manager.create('earlier', 'B 폴더야');
  manager.startAnalysis(earlier.id, options.signal);
  const latest = decide(manager, 'C 폴더 조회', 'correct', first.number);
  manager.startExecution(latest.id, options.signal);
  const stale = manager.applyAnalysis(earlier.id, { ...latest.analysis, summary: 'B 폴더 조회' });
  assert.equal(stale.status, 'cancelled');
  assert.equal(stale.changedBy.number, latest.number);
  assert.equal(manager.get(latest.id).status, 'running');
});

test('상태와 가능 여부는 조회만 하고 취소 대상이 모호하거나 종료됐으면 재확인을 기다린다', () => {
  const manager = createTaskManager();
  const first = decide(manager, '문서 요약', 'new', null);
  const status = decide(manager, '어디까지 했어?', 'status', first.number);
  assert.equal(status.result, '위임 #1 · 분석 완료 · 실행 전');
  decide(manager, '취소할 수 있어?', 'capability', first.number);
  const unclear = decide(manager, '그거', 'unknown', null, '무엇을 말하는 거야?');
  assert.equal(unclear.status, 'clarifying');
  assert.equal(unclear.question, '무엇을 말하는 거야?');
  assert.equal(decide(manager, '취소해', 'cancel', null).status, 'clarifying');
  assert.equal(manager.get(first.id), first);
  const finished = manager.update(first.id, { status: 'completed', result: '완료' });
  assert.equal(decide(manager, '요약 취소', 'cancel', first.number).status, 'clarifying');
  assert.equal(manager.get(first.id), finished);
});

test('작업 위치를 확인할 수 없으면 Codex를 실행하지 않고 Live에 경로를 되묻는다', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { manager, options } = codexSession();
  const { feedback, sent } = mockFeedback();
  const task = requestAt(manager, '문서 폴더 확인', 'documents/없는 경로');
  const run = t.mock.fn();
  feedback.trackTask(task.id, 'live-1');
  options.onUpdate = feedback.onTaskUpdate;
  options.resolveCwd = async () => undefined;
  startCodexTask(manager, task, options, run);
  await new Promise(setImmediate);
  const waiting = manager.get(task.id);
  assert.equal(waiting.status, 'clarifying');
  assert.equal(run.mock.callCount(), 0);
  t.mock.timers.tick(1000);
  assert.equal(sent[0].content, '확인 질문\n' + waiting.question);
  assert.doesNotMatch(sent[0].content, /documents|없는 경로/);
});

test('폴더 확인 중에 취소한 작업은 경로가 뒤늦게 확인돼도 시작하지 않는다', async (t) => {
  const { manager, options } = codexSession();
  const task = requestAt(manager, '자료 조회', 'documents');
  const check = Promise.withResolvers();
  options.resolveCwd = () => check.promise;
  const run = t.mock.fn();
  startCodexTask(manager, task, options, run);
  decide(manager, '조회 취소', 'cancel', task.number);
  check.resolve(mockPath('documents'));
  await new Promise(setImmediate);
  assert.equal(run.mock.callCount(), 0);
  assert.equal(manager.get(task.id).status, 'cancelled');
});

test('바탕화면 파일 요청에도 공통 작업 폴더 안내를 적용하고 거절 시 취소로 마친다', async () => {
  const { manager, options, reports } = codexSession();
  const task = requestAt(manager, '파이썬 계산기를 만들어 바탕 화면에 저장해 줘', 'desktop');
  let input;
  let decision;
  startCodexTask(
    manager,
    task,
    options,
    async (_, request, signal) => {
      input = request;
      decision = await request.askApproval(
        { kind: 'command', details: 'test', cancelOnDecline: true },
        signal,
      );
      return { status: 'cancelled' };
    },
    async () => 'decline',
  );
  await new Promise(setImmediate);
  assert.equal(input.cwd, mockPath('desktop'));
  assert.ok(input.instruction.includes(JSON.stringify(input.cwd)));
  assert.match(input.instruction, /상대 경로로 파일 변경 승인을 요청/);
  assert.equal(decision, 'cancel');
  assert.deepEqual(reports.map(taskLabel), ['Codex 승인 대기 중', 'Codex 작업 취소']);
});

test('진행 질문은 모델을 호출하지 않고 실제 작업 상태를 조회한다', async (t) => {
  const manager = createTaskManager();
  const create = t.mock.fn();
  const ask = (question) => {
    const { id } = manager.create(crypto.randomUUID(), question);
    return analyzeTask({ responses: { create } }, manager, id, new AbortController().signal);
  };
  assert.equal((await ask('지금 작업 중이야?')).result, '진행 중인 작업이 없어요.');
  const first = decide(manager, '파일 확인', 'new', null);
  manager.update(first.id, { status: 'running', ...plan });
  manager.update(first.id, { status: 'completed', result: '개인 파일 내용' });
  const current = decide(manager, '계산기 만들어 줘', 'new', null);
  manager.update(current.id, { status: 'running', ...plan });
  const question = decide(manager, '다른 검색', 'unknown', null, '어느 폴더야?');
  for (const phrase of [
    '작업중이냐고',
    '아직 하고 있어?',
    '지금 작업 중이야?',
    '어디까지 했어?',
    '작업 중인지 알려 줘',
    '작업이 진행 중이야?',
    '작업하고 있는 중이야?',
  ]) {
    const status = await ask(phrase);
    assert.equal(status.analysis.intent, 'status');
    assert.equal(status.analysis.executor, null);
    assert.equal(status.analysis.targetTaskNumber, current.number);
    assert.equal(status.result, '위임 #3 · 실행 중');
  }
  assert.equal((await ask('2번 작업 상태 알려줘')).result, '위임 #2 · 완료');
  assert.equal((await ask('위임 #2 상태는?')).result, '위임 #2 · 완료');
  assert.equal(
    (await ask('4번 작업 상태 알려줘')).result,
    '위임 #4 · 추가 확인 대기 중 · 어느 폴더야?',
  );
  manager.update(current.id, { status: 'awaitingApproval', ...plan });
  assert.equal((await ask('지금 진행 중이야?')).result, '위임 #3 · 승인 대기 중');
  assert.equal(manager.get(question.id).status, 'clarifying');
  assert.equal(manager.get(current.id).status, 'awaitingApproval');
  assert.equal(create.mock.callCount(), 0);
});

test('분석에 실패한 직후 상태를 물으면 이전 작업의 결과로 답하지 않는다', async () => {
  const manager = createTaskManager();
  decide(manager, '문서 요약', 'new', null);
  const task = manager.create('failed', '계산기 생성');
  manager.startAnalysis(task.id, new AbortController().signal);
  manager.update(task.id, { status: 'failed', error: '분석 실패' });
  const status = decide(manager, '다 됐어?', 'status', null);
  assert.equal(status.result, '위임 #2 · 실패 · 요청 분석 단계에서 중단되어 실행 전 · 분석 실패');
});

test('계산기 생성이 실패한 뒤 반복해서 물어도 이전 상태 조회를 대상으로 삼지 않는다', async () => {
  const manager = createTaskManager();
  const task = decide(manager, '계산기 생성', 'new', null);
  manager.update(task.id, { status: 'running', ...plan });
  manager.update(task.id, { status: 'failed', error: '내부 오류 원문' });
  for (const text of ['지금 작업 중이야?', '아직 작업하고 있어?', '작업 진행 상황은?']) {
    const request = manager.create(text, text);
    const status = await analyzeTask(null, manager, request.id, new AbortController().signal);
    assert.equal(status.result, '위임 #1 · 실패 · Codex');
    assert.equal(
      taskLabel({ ...status, statusAnswer: status.result }),
      '상태 확인 · 위임 #1 · 실패 · Codex',
    );
  }
});

test('작업이라는 단어가 섞인 명령이나 별도 대상 질문은 기존 분석을 거친다', async (t) => {
  const manager = createTaskManager();
  const create = t.mock.fn(async () =>
    response({ ...correction, intent: 'new', targetTaskNumber: null }),
  );
  const phrases = [
    '작업 중인 파일 찾아줘',
    '서버가 작업 중이야?',
    '작업 중이면 취소해',
    '작업 중이야? 영어로 번역해 줘',
  ];
  for (const text of phrases) {
    const request = manager.create(text, text);
    await analyzeTask({ responses: { create } }, manager, request.id, new AbortController().signal);
  }
  assert.equal(create.mock.callCount(), phrases.length);
});

test('같은 대상의 더 늦은 정정 응답은 이미 반영된 취소를 바꾸지 않는다', () => {
  const manager = createTaskManager();
  const first = decide(manager, '검색', 'new', null);
  const earlier = manager.create('correction', '정정');
  manager.update(earlier.id, { status: 'analyzing' });
  const latest = decide(manager, '첫 검색은 취소', 'cancel', first.number);
  const stale = manager.applyAnalysis(earlier.id, correction);
  assert.notEqual(stale.status, 'analyzed');
  assert.equal(manager.get(first.id).changedBy.number, latest.number);
  assert.equal(manager.get(latest.id), latest);
});

test('요청 원문이 없으면 과금 없이 재확인이 필요하다고 표시한다', async () => {
  const manager = createTaskManager();
  const task = manager.create('a');
  const result = await analyzeTask(null, manager, task.id, new AbortController().signal);
  assert.equal(result.status, 'clarifying');
  assert.ok(result.question);
});

function mockFeedback() {
  const sent = [];
  const logs = [];
  const feedback = createLiveTaskFeedback({ send: (data) => sent.push(JSON.parse(data)) }, (line) =>
    logs.push(line),
  );
  return { feedback, sent, logs };
}

test('Live의 실행 결과는 수신 시각으로 정렬하고 확인 질문과 상태·취소 안내는 따로 둔다', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { feedback, sent } = mockFeedback();
  const acknowledge = (index, start_ms) =>
    feedback.handle({
      type: 'session.commentary.appended',
      client_event_id: sent[index].event_id,
      start_ms,
    });
  for (const report of [
    { id: 'done', status: 'completed', liveResult: { content: '첫 결과' } },
    { id: 'failed', status: 'failed', error: '실행 실패' },
    { id: 'ask', status: 'clarifying', question: '어느 창이야?' },
    { id: 'cancel', status: 'cancelled' },
  ]) {
    feedback.trackTask(report.id, 'live-' + report.id);
    feedback.onTaskUpdate({ ...report, number: sent.length + 1, selectedExecutor: 'codex' });
    t.mock.timers.tick(1000);
  }
  feedback.send('live-status', [
    { id: 'status', number: 5, status: 'completed', statusAnswer: '작업이 끝났어.' },
  ]);
  assert.equal(feedback.latestResult(), undefined);
  acknowledge(1, 2000);
  assert.deepEqual(feedback.latestResult(), { id: 'failed', startMs: 2000 });
  acknowledge(0, 1000);
  acknowledge(2, 3000);
  acknowledge(3, 4000);
  acknowledge(4, 5000);
  assert.deepEqual(feedback.latestResult(), { id: 'failed', startMs: 2000 });
  assert.deepEqual(feedback.latestQuestion(), { id: 'ask', startMs: 3000 });
});

test('무음 자료와 거절된 원문은 제외하고 재전송한 요약을 받은 뒤에만 작업을 기억한다', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { feedback, sent } = mockFeedback();
  const task = {
    id: 'answer',
    number: 1,
    selectedExecutor: 'llm',
    status: 'completed',
    liveResult: { content: '원문', fallback: '요약', details: ['세부 내용'] },
  };
  feedback.trackTask(task.id, 'live-answer');
  feedback.onTaskUpdate(task);
  t.mock.timers.tick(1000);
  feedback.handle({
    type: 'session.thinking.appended',
    client_event_id: sent[0].event_id,
    start_ms: 1000,
  });
  feedback.handle({
    type: 'error',
    error: { client_event_id: sent[1].event_id, code: 'too_many_tokens' },
  });
  assert.equal(sent[2].content, '요약');
  assert.equal(feedback.latestResult(), undefined);
  feedback.handle({
    type: 'session.commentary.appended',
    client_event_id: sent[2].event_id,
    start_ms: 2000,
  });
  assert.deepEqual(feedback.latestResult(), { id: task.id, startMs: 2000 });

  feedback.trackTask('late', 'live-late');
  feedback.onTaskUpdate({ ...task, id: 'late', number: 2, liveResult: { content: '뒤늦은 결과' } });
  t.mock.timers.tick(1000);
  feedback.stop();
  assert.equal(feedback.latestResult(), undefined);
  feedback.handle({
    type: 'session.commentary.appended',
    client_event_id: sent.at(-1).event_id,
    start_ms: 3000,
  });
  assert.equal(feedback.latestResult(), undefined);
});

test('짧은 결과는 상세 설명까지 원문 그대로 대화가 잠잠해진 뒤 한 번만 보낸다', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { feedback, sent, logs } = mockFeedback();
  const { manager, options } = codexSession();
  const task = decide(manager, '다운로드 폴더 PDF 개수', 'new', null);
  const summary = '다운로드 폴더에 PDF가 3개 있어요.';
  const text = summary + '\r\n상세 파일 목록';
  feedback.trackTask(task.id, task.delegationId);
  options.onUpdate = feedback.onTaskUpdate;
  const run = async (_, input, signal) => {
    assert.deepEqual(input.outputSchema.properties.voiceSummary.type, ['string', 'null']);
    assert.match(input.instruction, /500토큰 이내.*voiceSummary는 null/);
    await input.askApproval({ kind: 'command', details: '조회 명령' }, signal);
    return codexResponse(text);
  };
  const running = startCodexTask(manager, task, options, run, async () => 'accept');
  feedback.send(task.delegationId, [codexReport(running)]);
  await new Promise(setImmediate);
  const report = codexReport(manager.get(task.id));
  assert.equal(report.result, text);
  assert.equal(manager.get(task.id).voiceSummary, undefined);
  feedback.onTaskUpdate(report);
  t.mock.timers.tick(500);
  feedback.waitForPause();
  t.mock.timers.tick(500);
  assert.equal(sent.length, 0);
  t.mock.timers.tick(1000);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, 'session.commentary.append');
  assert.equal(sent[0].delegation_id, task.delegationId);
  assert.equal(sent[0].content, '작업 결과\n' + text);
  assert.equal(logs.length, 0);
  feedback.handle({
    type: 'session.commentary.appended',
    client_event_id: sent[0].event_id,
    start_ms: 3000,
  });
  assert.deepEqual(logs, ['작업 위임 #1 · 결과 안내 전달']);
  assert.equal(feedback.latestQuestion(), undefined);
});

test('시간표를 찾고 과목 수를 확인한 뒤 이름을 물으면 Live에 다섯 과목을 순서대로 전한다', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { manager, options } = codexSession();
  const { feedback, sent } = mockFeedback();
  const file = '학사/시간표.txt';
  const find = requestAt(manager, '문서에서 시간표 찾아 줘', 'documents');
  startCodexTask(manager, find, options, async () =>
    codexResponse('시간표를 찾았어.', null, { summary: '시간표 발견', files: [file], folders: [] }),
  );
  await new Promise(setImmediate);
  const count = requestAt(manager, '거기서 지난 학기 몇 과목 들었어?', null, find.number);
  const summary = '지난 학기에 수강한 과목은 총 5개야.';
  startCodexTask(manager, count, options, async () =>
    codexResponse(summary, null, { summary, files: [file], folders: [] }),
  );
  await new Promise(setImmediate);

  const names = requestAt(manager, '그 과목 이름을 전부 알려 줘', null, count.number);
  const items = ['1. 기초 수학', '2. 글쓰기', '3. 자료구조 및 실습', '4. 음악', '5. 영어 2'];
  const result = [summary, '', ...items].join('\r\n');
  const run = t.mock.fn(async () =>
    codexResponse(result, null, { summary, files: [file], folders: [] }),
  );
  feedback.trackTask(names.id, names.delegationId);
  options.onUpdate = feedback.onTaskUpdate;
  startCodexTask(manager, names, options, run);
  await new Promise(setImmediate);
  const [, input] = run.mock.calls[0].arguments;
  const source = JSON.parse(input.instruction.split('\n').find((line) => line.startsWith('{')));
  assert.equal(source.number, count.number);
  assert.deepEqual(source.context.files, [resolve(mockPath('documents'), file)]);
  assert.equal(manager.get(names.id).result, result);
  t.mock.timers.tick(1500);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].delegation_id, names.delegationId);
  assert.equal(sent[0].content, '작업 결과\n' + result);
});

test('Codex가 폴더 후보를 묻고 사용자가 응이라고 답하면 원래 조건으로 조회를 이어간다', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { manager, options } = codexSession();
  const { feedback, sent } = mockFeedback();
  const first = requestAt(manager, '바탕화면 A 폴더에 PDF가 있어?', 'desktop');
  const result = 'A 폴더를 찾지 못했어요.\n상세 목록은 로그에서만 확인';
  const question = 'A 폴더가 없는데, B 폴더에서 PDF를 찾을까?';
  feedback.trackTask(first.id, 'live-first');
  options.onUpdate = feedback.onTaskUpdate;
  const running = startCodexTask(manager, first, options, async (_, input) => {
    assert.deepEqual(input.outputSchema.required, [
      'result',
      'voiceSummary',
      'question',
      'context',
    ]);
    assert.deepEqual(input.outputSchema.properties.context.required, [
      'summary',
      'files',
      'folders',
    ]);
    return codexResponse(result, question, { summary: 'B 폴더 후보', files: [], folders: ['B'] });
  });
  await new Promise(setImmediate);
  const waiting = manager.get(first.id);
  assert.equal(waiting.status, 'clarifying');
  assert.equal(waiting.result, result);
  assert.equal(waiting.question, question);
  assert.deepEqual(waiting.codexContext.folders, [resolve(mockPath('desktop'), 'B')]);
  assert.equal(taskLabel(codexReport(waiting)), 'Codex 추가 확인 필요');
  assert.equal(getTaskPose(manager.list()), 'idle');
  feedback.send('live-first', [codexReport(running)]);
  feedback.onTaskUpdate(codexReport(waiting));
  t.mock.timers.tick(1000);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].delegation_id, 'live-first');
  assert.equal(sent[0].content, '확인 질문\n' + question);
  assert.equal(feedback.latestQuestion(), undefined);
  feedback.handle({
    type: 'session.commentary.appended',
    client_event_id: sent[0].event_id,
    start_ms: 5000,
  });

  const reply = manager.create('live-reply', '응');
  const summary = '바탕화면 B 폴더에서 PDF 조회';
  const create = (body) => {
    const input = JSON.parse(body.input);
    assert.equal(input.lastQuestionNumber, first.number);
    assert.equal(input.tasks[0].question, question);
    assert.equal(input.tasks[0].result, undefined);
    assert.equal(input.tasks[0].codexContext, undefined);
    assert.equal(input.tasks[0].resultSummary, undefined);
    return response({
      ...correction,
      executor: 'codex',
      workingDirectory: 'desktop',
      intent: 'clarify',
      answerTo: 1,
      summary,
    });
  };
  const next = await analyzeTask(
    { responses: { create } },
    manager,
    reply.id,
    options.signal,
    feedback.latestQuestion().id,
  );
  feedback.trackTask(reply.id, reply.delegationId);
  const resumed = startCodexTask(manager, next, options, async () => codexResponse('PDF 2개'));
  assert.equal(resumed.instruction, summary);
  feedback.send(reply.delegationId, [codexReport(resumed), manager.get(first.id)]);
  assert.equal(feedback.latestQuestion(), undefined);
  assert.deepEqual(manager.get(first.id).changedBy, { number: reply.number, intent: 'clarify' });
  await new Promise(setImmediate);
  t.mock.timers.tick(1000);
  assert.equal(manager.get(reply.id).status, 'completed');
  assert.deepEqual(
    sent.map((event) => event.content),
    ['확인 질문\n' + question, '작업 결과\nPDF 2개'],
  );
});

test('질문을 말하기 전에 취소하면 Codex의 질문은 보내지 않는다', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { manager, options } = codexSession();
  const { feedback, sent } = mockFeedback();
  const task = decide(manager, '파일 조회', 'new', null);
  feedback.trackTask(task.id, 'live-first');
  options.onUpdate = feedback.onTaskUpdate;
  startCodexTask(manager, task, options, async () => codexResponse('후보 두 개', '어느 폴더야?'));
  await new Promise(setImmediate);
  const cancel = decide(manager, '조회 취소', 'cancel', task.number);
  feedback.send('live-cancel', [cancel, manager.get(task.id)]);
  t.mock.timers.tick(1000);
  assert.deepEqual(
    sent.map((event) => event.content),
    ['작업 취소 완료'],
  );
});

test('결과 속 물음표는 확인 질문으로 취급하지 않고 잘못된 질문은 읽어 주지 않는다', async () => {
  const { manager, options } = codexSession();
  const text = '문서 제목은 “오늘 뭐 하지?”입니다.';
  for (const question of [
    null,
    '줄바꿈\n세부 내용',
    '가'.repeat(121),
    'C:\\private\\파일을 볼까?',
  ]) {
    const task = decide(manager, '제목 확인 ' + manager.list().length, 'new', null);
    startCodexTask(manager, task, options, async () => codexResponse(text, question));
    await new Promise(setImmediate);
    const updated = manager.get(task.id);
    assert.equal(updated.status, question === null ? 'completed' : 'failed');
    assert.equal(updated.question, undefined);
  }
});

test('분석 응답보다 빠른 완료, 즉시 실패, 승인창 취소를 순서대로 한 번씩 전달한다', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { feedback, sent } = mockFeedback();
  const first = { id: 'a', number: 1, selectedExecutor: 'codex' };
  feedback.trackTask(first.id, 'live-a');
  feedback.onTaskUpdate(
    codexReport({ ...first, status: 'completed', result: '파일을 찾지 못했어요.' }),
  );
  feedback.send('live-a', [{ ...first, status: 'running' }]);
  feedback.trackTask('b', 'live-b');
  feedback.send('live-b', [
    {
      id: 'b',
      number: 2,
      selectedExecutor: 'codex',
      status: 'failed',
      error: '다른 작업이 진행 중이에요.',
    },
  ]);
  feedback.trackTask('c', 'live-c');
  feedback.onTaskUpdate({ id: 'c', number: 3, selectedExecutor: 'codex', status: 'cancelled' });
  for (let i = 0; i < 4; i++) t.mock.timers.tick(1000);
  assert.deepEqual(
    sent.map((event) => [event.delegation_id, event.content]),
    [
      ['live-a', '작업 결과\n파일을 찾지 못했어요.'],
      ['live-b', '작업 실패\n다른 작업이 진행 중이에요.'],
      ['live-c', '작업 취소 완료'],
    ],
  );
});

test('교체한 작업과 다른 세션의 결과를 무시하고 종료 시 대기 중인 안내도 지운다', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { feedback, sent } = mockFeedback();
  const report = codexReport({
    id: 'old',
    number: 1,
    selectedExecutor: 'codex',
    status: 'completed',
    result: '이전 결과',
  });
  feedback.trackTask('old', 'live-old');
  feedback.send('live-new', [
    { id: 'new', number: 2, status: 'running', selectedExecutor: 'codex' },
    { ...report, status: 'cancelled', changedBy: { number: 2, intent: 'correct' } },
  ]);
  feedback.onTaskUpdate(report);
  feedback.onTaskUpdate({ ...report, id: 'another-session' });
  t.mock.timers.tick(1000);
  feedback.trackTask('new', 'live-new');
  feedback.onTaskUpdate({ ...report, id: 'new' });
  feedback.stop();
  feedback.onTaskUpdate({ ...report, id: 'new' });
  t.mock.timers.tick(1000);
  assert.equal(sent.length, 0);
});

test('500토큰까지 원문을 보내고 501토큰이면 같은 Codex 응답의 음성 요약만 보낸다', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { manager, options } = codexSession();
  const { feedback, sent } = mockFeedback();
  options.onUpdate = feedback.onTaskUpdate;
  const context = { summary: '후속 작업용 요약', files: ['자료.txt'], folders: [] };
  const voiceSummary = '문서에서 사과라는 표현을 250번 확인했어.';
  const full = '사과' + ' 사과'.repeat(249);
  for (const [index, result] of [full, full + '.'].entries()) {
    assert.equal(countTokens(result), 500 + index);
    const task = decide(manager, '문서 확인 ' + index, 'new', null);
    const run = t.mock.fn(async () =>
      codexResponse(result, null, context, index === 0 ? null : voiceSummary),
    );
    feedback.trackTask(task.id, task.delegationId);
    startCodexTask(manager, task, options, run);
    await new Promise(setImmediate);
    t.mock.timers.tick(1000);
    assert.equal(run.mock.callCount(), 1);
    const completed = manager.get(task.id);
    assert.equal(codexReport(completed).result, result);
    assert.equal(completed.codexContext.summary, context.summary);
    assert.equal(sent[index].delegation_id, task.delegationId);
    assert.ok(countTokens(sent[index].content) <= 500);
  }
  assert.deepEqual(
    sent.map((event) => event.content),
    [full, '작업 결과\n' + voiceSummary],
  );
});

test('Codex가 긴 결과에 요약을 생략하면 추가 호출 없이 검증한 후속 작업 요약만 전달한다', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { manager, options } = codexSession();
  const { feedback, sent } = mockFeedback();
  options.onUpdate = feedback.onTaskUpdate;
  const result = '사과' + ' 사과'.repeat(249) + '.';
  const summary = '사과 250개 확인';
  const run = t.mock.fn(async () =>
    codexResponse(result, null, { summary, files: ['개인.txt'], folders: ['내 자료'] }),
  );
  const task = decide(manager, '수량 확인', 'new', null);
  feedback.trackTask(task.id, task.delegationId);
  startCodexTask(manager, task, options, run);
  await new Promise(setImmediate);
  t.mock.timers.tick(1000);
  assert.equal(run.mock.callCount(), 1);
  assert.equal(manager.get(task.id).result, result);
  assert.deepEqual(
    sent.map((event) => event.content),
    ['작업 결과\n' + summary],
  );
  assert.doesNotMatch(JSON.stringify(sent), /개인\.txt|내 자료|mock-home/);
});

test('원문과 두 요약 모두 길이와 민감한 경로를 검사하고 안전한 내용이 없으면 로그만 안내한다', () => {
  const long = '파일 '.repeat(510);
  const logOnly = '작업 결과는 이벤트 로그에서 확인할 수 있어요.';
  for (const [result, voiceSummary, expected] of [
    ['완료\nC:\\private\\파일.txt', '파일을 만들었어.', '작업 결과\n파일을 만들었어.'],
    ['```text\n수학, 영어\n```', undefined, '작업 결과\n```text\n수학, 영어\n```'],
    ['```text\n.env\n```', undefined, logOnly],
    [long, '여기에 있어. C:\\private\\자료', logOnly],
    [long, long, logOnly],
    [long, '', logOnly],
    [long, undefined, logOnly],
  ]) {
    const report = codexReport({ status: 'completed', result, voiceSummary });
    assert.equal(report.liveResult.content, expected);
    assert.equal(report.liveResult.fallback, undefined);
    assert.equal(report.result, result);
  }
  for (const summary of ['확인한 위치 C:\\private\\자료', '\\\\server\\자료', '.env', '']) {
    const report = codexReport({ status: 'completed', result: long, codexContext: { summary } });
    assert.equal(report.liveResult.content, logOnly);
  }
});

test('Live가 길이 초과로 거절한 위임만 동일한 ID로 요약을 한 번 재전송한다', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { feedback, sent, logs } = mockFeedback();
  for (const id of ['a', 'b', 'c']) {
    feedback.trackTask(id, 'live-' + id);
    feedback.onTaskUpdate(
      codexReport({
        id,
        number: sent.length + 1,
        status: 'completed',
        result: '사과' + ' 사과'.repeat(249),
        codexContext: { summary: '요약 ' + id },
      }),
    );
    t.mock.timers.tick(1000);
  }
  const reject = (index, message = 'Maximum length is 500 tokens') =>
    feedback.handle({ type: 'error', error: { client_event_id: sent[index].event_id, message } });
  assert.equal(reject(1), true);
  assert.equal(sent[3].delegation_id, 'live-b');
  assert.notEqual(sent[3].event_id, sent[1].event_id);
  assert.equal(sent[3].content, '작업 결과\n요약 b');
  assert.equal(logs.length, 0);
  assert.equal(reject(1), false);
  reject(3);
  reject(0, 'Unknown delegation');
  feedback.stop();
  reject(2);
  assert.equal(sent.length, 4);
  assert.equal(logs.length, 2);
});

test('확인 질문은 Live 위임 ID로 보내고 서버가 받은 뒤에만 답변의 단서로 쓴다', () => {
  const { feedback, sent, logs } = mockFeedback();
  const manager = createTaskManager();
  const task = decide(manager, 'PDF 개수 조회', 'unknown', null, '어느 폴더에서 셀까?');
  feedback.send(task.delegationId, [task]);
  const event = sent[0];
  assert.equal(event.type, 'session.commentary.append');
  assert.equal(event.delegation_id, task.delegationId);
  assert.notEqual(event.delegation_id, task.id);
  assert.equal(event.content, '확인 질문\n' + task.question);
  assert.equal(feedback.latestQuestion(), undefined);
  const ack = {
    type: 'session.commentary.appended',
    client_event_id: event.event_id,
    start_ms: 1200,
  };
  assert.equal(feedback.handle(ack), true);
  assert.deepEqual(feedback.latestQuestion(), { id: task.id, startMs: 1200 });
  assert.equal(feedback.handle(ack), false);
  const reply = decide(manager, '다운로드 폴더', 'clarify', task.number, null, task.number);
  feedback.send(reply.delegationId, [reply, manager.get(task.id)]);
  assert.equal(feedback.latestQuestion(), undefined);
  assert.equal(sent.length, 1);
  assert.equal(logs.length, 1);
  assert.doesNotMatch(logs[0], /폴더|PDF/);
});

test('질문 전달 실패를 세션 오류와 구분하고 정정 뒤 늦게 도착한 수신 확인은 무시한다', () => {
  const { feedback, sent, logs } = mockFeedback();
  const manager = createTaskManager();
  const task = decide(manager, '검색', 'unknown', null, '뭘 찾을까?');
  feedback.send('a', [task]);
  assert.equal(
    feedback.handle({ type: 'error', error: { client_event_id: sent[0].event_id } }),
    true,
  );
  assert.equal(feedback.handle({ type: 'error', error: { client_event_id: 'other' } }), false);
  assert.match(logs[0], /전달 실패/);
  feedback.send('b', [task]);
  const replacement = decide(manager, '그게 아니라 파일 정리해', 'correct', task.number);
  feedback.send('c', [replacement, manager.get(task.id)]);
  feedback.handle({
    type: 'session.commentary.appended',
    client_event_id: sent[1].event_id,
    start_ms: 500,
  });
  assert.equal(feedback.latestQuestion(), undefined);
  assert.equal(sent.length, 2);
  assert.equal(logs.length, 1);
});

test('취소 대상을 되물어도 GPT-Live에는 취소 완료 사실만 한 번 전달한다', () => {
  const { feedback, sent, logs } = mockFeedback();
  const manager = createTaskManager();
  const first = decide(manager, '검색', 'new', null);
  const question = decide(manager, '그거 취소해', 'unknown', null, '어느 작업을 취소할까?');
  feedback.send('ask', [question]);
  assert.equal(sent[0].content, '확인 질문\n' + question.question);
  feedback.handle({
    type: 'session.commentary.appended',
    client_event_id: sent[0].event_id,
    start_ms: 100,
  });

  const reply = decide(manager, '첫 번째', 'cancel', first.number, null, question.number);
  const reports = [reply, manager.get(first.id), manager.get(question.id)];
  // 배포 모드에서도 원문이나 분석 결과 없이 취소 사유를 구분한다.
  feedback.send(
    'cancel',
    reports.map(({ id, number, status, changedBy }) => ({ id, number, status, changedBy })),
  );
  assert.equal(sent.length, 2);
  assert.equal(sent[1].delegation_id, 'cancel');
  assert.equal(sent[1].content, '작업 취소 완료');
  feedback.handle({
    type: 'session.commentary.appended',
    client_event_id: sent[1].event_id,
    start_ms: 500,
  });
  assert.equal(feedback.latestQuestion(), undefined);
  assert.match(logs.at(-1), /취소 안내 전달/);
});

test('상태를 물으면 그 상태만 전달하고 파일 내용이나 취소 안내는 보내지 않는다', () => {
  const { feedback, sent } = mockFeedback();
  const manager = createTaskManager();
  const task = decide(manager, '검색', 'new', null);
  const status = decide(manager, '진행 상황', 'status', task.number);
  feedback.send('status', [
    { id: status.id, number: status.number, status: status.status, statusAnswer: status.result },
  ]);
  feedback.send('result', [{ ...task, status: 'completed', result: '개인 파일 내용' }]);
  feedback.send('closed', [{ ...task, status: 'cancelled' }]);
  feedback.send('failed', [{ ...task, status: 'failed' }]);
  feedback.send('empty', []);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].content, '위임 #1 · 분석 완료 · 실행 전');
  feedback.handle({
    type: 'session.commentary.appended',
    client_event_id: sent[0].event_id,
    start_ms: 100,
  });
  assert.equal(feedback.latestQuestion(), undefined);
});

test('짧은 답을 원래 요청 및 확인 질문과 함께 분석하고 실행은 승인하지 않는다', async () => {
  const manager = createTaskManager();
  const first = decide(manager, '여기 PDF 몇 개야?', 'unknown', null, '다운로드 폴더 말하는 거야?');
  const reply = manager.create('b', '응');
  const create = (body) => {
    const input = JSON.parse(body.input);
    assert.equal(input.lastQuestionNumber, first.number);
    assert.equal(input.tasks[0].request, first.originalRequest);
    assert.equal(input.tasks[0].question, first.question);
    assert.equal(input.originalRequest, '응');
    return response({
      intent: 'clarify',
      executor: 'codex',
      workingDirectory: 'downloads',
      answerTo: 1,
      targetTaskNumber: 1,
      summary: plan.instruction,
      question: null,
    });
  };
  const result = await analyzeTask(
    { responses: { create } },
    manager,
    reply.id,
    new AbortController().signal,
    first.id,
  );
  assert.equal(result.status, 'analyzed');
  assert.equal(result.analysis.summary, plan.instruction);
  assert.equal(result.analysis.executor, 'codex');
  assert.equal(result.executor, undefined);
  assert.deepEqual(manager.get(first.id).changedBy, { number: 2, intent: 'clarify' });
});

test('직전 확인 질문에서 확정한 게임 이름으로 원래 실행 요청을 이어간다', async () => {
  const manager = createTaskManager();
  const first = decide(
    manager,
    '혹시 쉐이더스 투라는 게임 있는데 그거 게임 실행해 줄 수 있어',
    'unknown',
    null,
    '혹시 슬더스 2, 그러니까 슬레이 더 스파이어 2 말하는 거야? 아니면 다른 게임이야?',
  );
  const signal = new AbortController().signal;
  const clarification = {
    ...correction,
    intent: 'clarify',
    executor: 'codex',
    targetTaskNumber: first.number,
    answerTo: first.number,
    summary: '슬더스 2 실행',
    targetApp: '슬더스 2',
    targetAppName: 'Slay the Spire 2',
    windowAction: 'open',
  };
  async function reply(text, change, questionId) {
    const task = manager.create(crypto.randomUUID(), text);
    const create = () => response({ ...clarification, ...change });
    return analyzeTask({ responses: { create } }, manager, task.id, signal, questionId);
  }
  for (const [text, change, id] of [
    ['맞아', {}, undefined],
    ['맞아', { answerTo: null }, first.id],
    ['아니 그거 말고', {}, first.id],
    ['맞아', { targetApp: '크롬', targetAppName: 'Google Chrome' }, first.id],
    ['맞아', { targetAppName: 'Slay the Spire 1' }, first.id],
  ]) {
    const rejected = await reply(text, change, id);
    assert.equal(rejected.status, 'clarifying');
    assert.equal(manager.startExecution(rejected.id, signal), undefined);
    assert.equal(manager.get(first.id), first);
  }
  const confirmed = await reply('맞아, 맞아', {}, first.id);
  assert.equal(confirmed.status, 'analyzed');
  assert.equal(confirmed.analysis.targetAppName, 'Slay the Spire 2');
  assert.equal(confirmed.analysis.executor, 'codex');
  assert.equal(confirmed.executor, undefined);
  assert.equal(manager.get(first.id).status, 'cancelled');
  assert.equal((await reply('응', {}, first.id)).status, 'failed');
});

test('새 요청은 질문을 유지하고 취소 대상에 대한 답변은 질문과 대상만 처리한다', () => {
  const manager = createTaskManager();
  const first = decide(manager, '파일 찾기', 'new', null);
  const second = decide(manager, '문서 요약', 'new', null);
  const question = decide(manager, '취소해', 'unknown', null, '어느 작업을 취소할까?');
  const other = decide(manager, '날씨 검색', 'new', null);
  assert.equal(manager.get(question.id), question);
  const reply = decide(manager, '두 번째', 'cancel', second.number, null, question.number);
  assert.equal(reply.status, 'completed');
  assert.deepEqual(manager.get(second.id).changedBy, { number: reply.number, intent: 'cancel' });
  assert.deepEqual(manager.get(question.id).changedBy, { number: reply.number, intent: 'clarify' });
  assert.equal(manager.get(first.id), first);
  assert.equal(manager.get(other.id), other);
});

test('다시 물어본 뒤 앞선 질문에 대한 늦은 답변으로 다른 작업을 취소하지 않는다', () => {
  const manager = createTaskManager();
  const first = decide(manager, '파일 찾기', 'new', null);
  const question = decide(manager, '취소해', 'unknown', null, '파일 찾기 말하는 거야?');
  const next = decide(manager, '아니', 'unknown', null, '무엇을 취소할까?', question.number);
  assert.equal(next.status, 'clarifying');
  assert.equal(manager.get(question.id).changedBy.number, next.number);
  const stale = decide(manager, '응', 'cancel', first.number, null, question.number);
  assert.equal(stale.status, 'failed');
  assert.equal(manager.get(first.id), first);
  assert.equal(manager.get(next.id), next);
});

test('분석 실패 원인을 로그·음성·상태 조회에 남기되 실행하지 않고 응답 원문을 노출하지 않는다', async () => {
  const signal = new AbortController().signal;
  const screen = {
    ...correction,
    intent: 'new',
    targetTaskNumber: null,
    executor: 'computerUse',
    screenMode: 'actions',
  };
  const replies = [
    [response(correction), /이전 작업/],
    [response({ ...screen, targetApp: '실행 파일', targetAppName: 'app.exe' }), /제품명 형식/],
    [response({ ...screen, screenMode: null }), /조작 모드/],
    [response({ ...screen, answerTo: 7 }), /확인 질문/],
    [
      response({ ...correction, intent: 'capability', executor: null, targetTaskNumber: null }),
      /지원 범위/,
    ],
    [{ status: 'incomplete', output_text: '' }, /중단/],
    [{ status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } }, /길이 제한/],
    [{ status: 'incomplete', incomplete_details: { reason: 'content_filter' } }, /콘텐츠 필터/],
    [{ status: 'completed', output_text: '' }, /비어/],
    [
      {
        status: 'completed',
        output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'sensitive' }] }],
      },
      /거절/,
    ],
    [{ status: 'completed', output_text: 'sensitive' }, /JSON/],
    [new APIConnectionTimeoutError({ message: 'sensitive' }), /시간이 초과/],
    [new APIConnectionError({ message: 'sensitive' }), /연결하지 못/],
    [Object.assign(new Error('sensitive'), { status: 429 }), /사용량/],
  ];
  for (const [reply, reason] of replies) {
    const manager = createTaskManager();
    const task = manager.create('play', '여기 있는 1턴 한 번 네가 플레이해주라고');
    const create = () => {
      if (reply instanceof Error) throw reply;
      return reply;
    };
    const result = await analyzeTask({ responses: { create } }, manager, task.id, signal);
    assert.equal(result.status, 'failed');
    assert.match(result.error, reason);
    assert.doesNotMatch(result.error, /sensitive/);
    assert.equal(result.analysis, undefined);
    assert.equal(startOrchestrator(manager, result, { signal }), undefined);
    const report = managerReport(result);
    assert.equal(report.selectedExecutor, undefined);
    assert.match(taskLabel(report), /Task Manager 분석 실패 · 실행 전/);
    assert.match(taskLabel(report), reason);
    const { feedback, sent } = mockFeedback();
    feedback.trackTask(task.id, task.delegationId);
    feedback.send(task.delegationId, [report]);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].content, `요청 분석 실패 · 실행 전\n${result.error}`);
    const check = manager.create('check', '지금 하고 있는 거야?');
    const status = await analyzeTask(null, manager, check.id, signal);
    assert.match(managerReport(status).statusAnswer, reason);
    assert.equal(taskActivity(manager.list()), '진행 중인 작업 없음');
  }
});

test('세션 종료와 작업 취소 이후 도착한 분석 결과는 버린다', async () => {
  for (const stop of ['disconnect', 'cancel']) {
    const manager = createTaskManager();
    const controller = new AbortController();
    const task = manager.create('a', '확인해 줘');
    const create = async () => response({ ...correction, intent: 'new', targetTaskNumber: null });
    const pending = analyzeTask({ responses: { create } }, manager, task.id, controller.signal);
    if (stop === 'disconnect') controller.abort();
    else manager.update(task.id, { status: 'cancelled' });
    assert.equal(await pending, undefined);
    assert.equal(manager.get(task.id).analysis, undefined);
  }
});

function part(speaker, text, startMs) {
  return { speaker, text, sessionStart: 1, startMs, endMs: startMs + 100 };
}

test('위임 시각으로 자막을 나눠 늦은 조각은 합치고 뒤이은 정정은 분리한다', () => {
  const parts = [
    part('나', '이만가수', 100),
    part('AI', '응, 이만가수?', 650),
    part('나', ' 찾아줘', 400),
    part('나', '아니, 리만 가설', 900),
    part('AI', '알겠어', 1100),
  ];
  assert.deepEqual(getTaskContext(parts, -1, 600), {
    originalRequest: '이만가수 찾아줘',
    recentConversation: [],
  });
  assert.deepEqual(getTaskContext(parts, 600, 1300), {
    originalRequest: '아니, 리만 가설',
    recentConversation: [
      { speaker: '나', text: '이만가수 찾아줘' },
      { speaker: 'AI', text: '응, 이만가수?' },
    ],
  });
  const rapid = [part('나', '첫 요청', 100), part('나', '정정', 400)];
  assert.equal(getTaskContext(rapid, 300, 600).originalRequest, '정정');
  const overlap = [
    part('나', '다운로드', 100),
    part('AI', '응', 220),
    part('나', ' 폴더 봐 줘', 400),
  ];
  assert.equal(getTaskContext(overlap, -1, 600).originalRequest, '다운로드 폴더 봐 줘');
});

test('새 창 조건과 검색어가 세 자막으로 나뉘어도 한 번의 Codex 위임에 함께 남긴다', async () => {
  const parts = [
    part('나', '메모장 옮겨 줘', 0),
    part('AI', '창을 오른쪽으로 옮겼어.', 1300),
    part('나', '여기서 혹시 크롬 새 창으로 열어가지고', 2800),
    part('나', '거기서', 5500),
    part('나', '어, 이세계 아이돌 좀 검색해줄래', 8300),
  ];
  const context = getTaskContext(parts, -1, 9000);
  assert.equal(
    context.originalRequest,
    '여기서 혹시 크롬 새 창으로 열어가지고 거기서 어, 이세계 아이돌 좀 검색해줄래',
  );
  assert.deepEqual(
    context.recentConversation.map((line) => line.text),
    parts.slice(0, 2).map((p) => p.text),
  );
  assert.equal(
    getTaskContext(parts, 4700, 9000).originalRequest,
    '거기서 어, 이세계 아이돌 좀 검색해줄래',
  );
  const manager = createTaskManager();
  const task = manager.create('search', context.originalRequest, context.recentConversation);
  const create = () =>
    response({
      ...correction,
      intent: 'new',
      targetTaskNumber: null,
      executor: 'codex',
      summary: '크롬 새 창을 열고 이세계 아이돌을 검색해 결과를 표시한다.',
    });
  const result = await analyzeTask(
    { responses: { create } },
    manager,
    task.id,
    new AbortController().signal,
  );
  assert.equal(result.status, 'analyzed');
  assert.equal(result.analysis.executor, 'codex');
  assert.equal(result.analysis.screenMode, null);
  assert.equal(result.analysis.windowAction, null);
  assert.equal(result.analysis.targetApp, null);
  assert.match(result.analysis.summary, /크롬 새 창.*이세계 아이돌/);
});

test('사용자 자막이 없으면 AI 응답이나 이전 요청을 원문으로 쓰지 않는다', () => {
  const parts = [part('나', '이전 요청', 0), part('AI', '응', 500), part('나', '  ', 900)];
  assert.equal(getTaskContext(parts, 300, 1200).originalRequest, undefined);
  assert.equal(getTaskContext(parts, -1, 15000).originalRequest, undefined);
  assert.deepEqual(getTaskContext([], -1, 500).recentConversation, []);
});

test('최근 12개 발화를 보관하고 등록 뒤에는 대화가 바뀌지 않는다', () => {
  const parts = Array.from({ length: 15 }, (_, i) =>
    part(i % 2 ? 'AI' : '나', String(i), i * 2000),
  );
  const context = getTaskContext(parts, -1, 29000);
  assert.equal(isTaskContext(context), true);
  const manager = createTaskManager();
  const task = manager.create('a', context.originalRequest, context.recentConversation);
  context.recentConversation[0].text = '변경';
  assert.equal(manager.create('a', '중복'), task);
  assert.equal(task.originalRequest, '14');
  assert.deepEqual(
    task.recentConversation.map((line) => line.text),
    parts.slice(2, 14).map((line) => line.text),
  );
  assert.ok(Object.isFrozen(task.recentConversation));
  assert.ok(Object.isFrozen(task.recentConversation[0]));
});

test('최근 대화 범위에서 발화 시작 전에 전달된 결과만 연결한다', () => {
  const parts = Array.from({ length: 15 }, (_, i) =>
    part(i % 2 ? 'AI' : '나', String(i), i * 2000),
  );
  const hint = (startMs) =>
    getTaskContext(parts, -1, 29000, { id: 'result', startMs }).lastResultId;
  assert.equal(hint(1000), undefined);
  assert.equal(hint(25900), 'result');
  assert.equal(hint(28000), undefined);
  assert.equal(hint(28500), undefined);
});

test('접수 순서와 다른 결과 전달 순서를 분석에 알리고 사용자가 선택한 답변을 우선한다', async () => {
  const { manager, options } = codexSession();
  const first = llmRequest(manager, 'first');
  const second = llmRequest(manager, 'second');
  manager.startExecution(second.id, options.signal);
  const selected = manager.update(second.id, { status: 'completed', result: '앞서 들은 답변' });
  manager.startExecution(first.id, options.signal);
  manager.update(first.id, { status: 'completed', result: '방금 들은 답변 https://example.com' });
  const lines = [part('AI', '방금 들은 답변', 500), part('나', '그 전 것 더 설명해 줘', 1200)];
  const context = getTaskContext(lines, -1, 1350, { id: first.id, startMs: 400 });
  const task = manager.create(
    'follow',
    context.originalRequest,
    context.recentConversation,
    context.lastResultId,
  );
  const create = (body) => {
    const { lastResultNumber, tasks } = JSON.parse(body.input);
    assert.equal(lastResultNumber, first.number);
    assert.equal(tasks[0].resultSummary, '방금 들은 답변');
    assert.equal(tasks[1].resultSummary, undefined);
    return response({ ...correction, intent: 'followUp', targetTaskNumber: second.number });
  };
  const analyzed = await analyzeTask({ responses: { create } }, manager, task.id, options.signal);
  assert.equal(manager.startExecution(analyzed.id, options.signal).source, selected);
  assert.equal(
    createTaskManager().create('other', '이건?', [], first.id).lastResultNumber,
    undefined,
  );
  assert.equal(manager.create('later', '이건?', [], task.id).lastResultNumber, undefined);
});

test('IPC에서 잘못된 화자, 원문, 대화 길이를 거부한다', () => {
  const line = { speaker: '나', text: '확인해 줘' };
  assert.equal(isTaskContext({ recentConversation: [] }), true);
  assert.equal(isTaskContext(null), false);
  assert.equal(isTaskContext({ originalRequest: 42, recentConversation: [] }), false);
  assert.equal(isTaskContext({ recentConversation: [{ ...line, speaker: 'system' }] }), false);
  assert.equal(isTaskContext({ recentConversation: Array(13).fill(line) }), false);
  assert.equal(isTaskContext({ recentConversation: [], lastResultId: 1 }), false);
  const long = part('나', '가'.repeat(8193), 0);
  assert.equal(isTaskContext({ originalRequest: long.text, recentConversation: [] }), false);
  assert.equal(getTaskContext([long], -1, 500).originalRequest, undefined);
});

test('같은 위임은 한 번만 등록하고, 다른 작업과 구분한다', () => {
  const manager = createTaskManager();
  const first = manager.create('a', 'PDF 몇 개야?');
  assert.equal(first.status, 'pending');
  assert.equal(manager.create('a'), first);
  const second = manager.create('b');
  assert.notEqual(first.id, second.id);
  assert.deepEqual(manager.list(), [first, second]);
  assert.equal(manager.get(first.id).originalRequest, 'PDF 몇 개야?');
  assert.equal(manager.update('unknown', { status: 'cancelled' }), undefined);
  assert.equal(createTaskManager().list().length, 0);
});

test('대상 확인과 실행 승인을 구분하고, 종료된 작업은 변경하지 않는다', () => {
  const manager = createTaskManager();
  const { id } = manager.create('a', 'PDF 몇 개야?');
  assert.equal(manager.update(id, { status: 'running', ...plan }), undefined);
  manager.update(id, { status: 'analyzing' });
  manager.update(id, { status: 'clarifying', question: '어느 폴더에서 셀까?' });
  assert.equal(manager.get(id).question, '어느 폴더에서 셀까?');
  assert.equal(manager.update(id, { status: 'running', ...plan }), undefined);
  manager.update(id, { status: 'analyzing' });
  assert.equal(manager.get(id).question, undefined);
  manager.update(id, { status: 'awaitingApproval', ...plan });
  assert.equal(
    manager.update(id, { status: 'running', ...plan, instruction: '다른 작업' }),
    undefined,
  );
  manager.update(id, { status: 'running', ...plan });
  manager.update(id, { status: 'completed', result: 'PDF 2개' });
  assert.equal(manager.get(id).result, 'PDF 2개');
  assert.equal(manager.get(id).originalRequest, 'PDF 몇 개야?');
  assert.equal(manager.get(id).instruction, plan.instruction);
  assert.equal(manager.create('a').status, 'completed');
  assert.equal(manager.update(id, { status: 'cancelled' }), undefined);
});

test('직접 상태를 바꿔도 Codex 실행은 두 건까지 허용하고 취소 후 늦은 결과는 무시한다', () => {
  const manager = createTaskManager();
  const a = manager.create('a');
  const b = manager.create('b');
  const c = manager.create('c');
  for (const task of [a, b, c]) manager.update(task.id, { status: 'analyzing' });
  manager.update(a.id, { status: 'running', ...plan });
  manager.update(c.id, { status: 'running', ...plan });
  assert.equal(manager.update(b.id, { status: 'running', ...plan }), undefined);
  manager.update(a.id, { status: 'cancelled' });
  assert.equal(manager.update(a.id, { status: 'completed', result: '늦은 응답' }), undefined);
  assert.equal(manager.update(b.id, { status: 'running', ...plan }).status, 'running');
  manager.update(b.id, { status: 'failed', error: '폴더 없음' });
  assert.equal(manager.get(b.id).error, '폴더 없음');
  assert.equal(manager.update(b.id, { status: 'analyzing' }), undefined);
});
