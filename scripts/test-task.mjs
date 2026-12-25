import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLiveTaskFeedback } from '../app/lib/liveTaskFeedback.ts';
import { getTaskPose } from '../app/lib/status/avatar.ts';
import { taskLabel } from '../app/lib/status/taskLabels.ts';
import { getTaskContext, isTaskContext } from '../app/lib/transcript.ts';
import { analyzeTask } from '../src/task/analyze.ts';
import { codexReport, startCodexTask } from '../src/task/codex.ts';
import { createTaskManager } from '../src/task/index.ts';

const plan = { executor: 'codex', instruction: '다운로드 폴더에서 PDF 개수 조회' };

// 실제 결제 없이 Responses API 호출 인자와 처리 결과를 확인한다.
const correction = {
  intent: 'correct',
  executor: 'llm',
  answerTo: null,
  targetTaskNumber: 1,
  summary: '수학의 리만 가설 검색',
  question: null,
};
const response = (analysis) => ({ status: 'completed', output_text: JSON.stringify(analysis) });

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
      summary: request,
      question: null,
    };
    const create = (body) => {
      calls++;
      const { schema } = body.text.format;
      assert.ok(schema.required.includes('executor'));
      assert.deepEqual(schema.properties.executor.enum, ['codex', 'computerUse', 'llm', null]);
      const previous = JSON.parse(body.input).tasks.at(-1);
      if (index) assert.equal(previous.analysis.executor, samples[index - 1][1]);
      return response(analysis);
    };
    const result = await analyzeTask({ responses: { create } }, manager, task.id, signal);
    assert.equal(result.status, 'analyzed');
    assert.equal(result.analysis.executor, executor);
    assert.equal(result.executor, undefined);
    assert.equal(result.instruction, undefined);
    assert.equal(taskLabel({ ...result, selectedExecutor: result.analysis.executor }), label);
    if (index) assert.equal(manager.list()[index - 1].status, 'cancelled');
  }
  assert.equal(calls, samples.length);
});

test('도구가 누락되거나 의도와 맞지 않는 분석은 기존 작업을 바꾸지 않는다', async () => {
  const manager = createTaskManager();
  const first = decide(manager, '파일 검색', 'new', null);
  const invalid = [
    { ...correction, executor: undefined },
    { ...correction, executor: 'shell' },
    { ...correction, executor: null },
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

function decide(manager, request, intent, targetTaskNumber, question = null, answerTo = null) {
  const task = manager.create(request, request);
  manager.update(task.id, { status: 'analyzing' });
  return manager.applyAnalysis(task.id, {
    intent,
    answerTo,
    targetTaskNumber,
    executor: ['new', 'correct', 'clarify'].includes(intent) ? 'codex' : null,
    summary: request,
    question,
  });
}

// Codex 실행과 승인창도 모의 함수로 대체한다.
function codexSession() {
  const session = new AbortController();
  const reports = [];
  const options = {
    version: '0.1.0',
    cwd: 'project',
    downloads: 'downloads',
    desktop: 'desktop',
    signal: session.signal,
    onUpdate: (report) => reports.push(report),
  };
  return { manager: createTaskManager(), session, options, reports };
}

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
  assert.equal(getTaskPose([{ ...task, executor: 'llm', status: 'running' }]), 'idle');
});

test('분석한 Codex 요청을 한 번 실행하고 같은 위임에 최종 답을 저장한다', async (t) => {
  const { manager, options, reports } = codexSession();
  const task = manager.create('a', '거기서 개수 알려줘', [{ speaker: '나', text: '이전 발화' }]);
  const analysis = {
    ...correction,
    intent: 'new',
    targetTaskNumber: null,
    executor: 'codex',
    summary: plan.instruction,
  };
  const client = { responses: { create: () => response(analysis) } };
  const analyzed = await analyzeTask(client, manager, task.id, options.signal);
  const run = t.mock.fn(async () => ({
    status: 'completed',
    text: 'PDF 2개',
    commandSucceeded: true,
  }));
  const running = startCodexTask(manager, analyzed, options, run);
  assert.equal(running.status, 'running');
  assert.equal(running.instruction, plan.instruction);
  assert.equal(taskLabel({ ...running, selectedExecutor: running.executor }), 'Codex 실행 중');
  assert.equal(startCodexTask(manager, analyzed, options, run), undefined);
  assert.equal(run.mock.callCount(), 1);
  const [, input] = run.mock.calls[0].arguments;
  assert.equal(input.cwd, options.downloads);
  assert.ok(input.instruction.includes(plan.instruction));
  assert.ok(!input.instruction.includes('이전 발화'));
  await Promise.resolve();
  assert.equal(manager.get(task.id).result, 'PDF 2개');
  assert.equal(reports.length, 1);
  assert.equal(reports[0].id, task.id);
  assert.equal(taskLabel(reports[0]), 'Codex 완료 · PDF 2개');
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

test('승인을 기다리는 동안 다른 실행을 막고 답변 후 같은 작업을 이어 간다', async () => {
  const { manager, options, reports } = codexSession();
  const task = decide(manager, '프로젝트 파일 확인', 'new', null);
  const approval = Promise.withResolvers();
  const run = async (_, input, signal) => {
    assert.equal(input.cwd, options.cwd);
    const decision = await input.askApproval({ kind: 'command', details: '조회' }, signal);
    return { status: 'completed', text: decision };
  };
  startCodexTask(manager, task, options, run, () => approval.promise);
  assert.equal(taskLabel(reports[0]), 'Codex 승인 대기 중');
  const second = decide(manager, '문서 목록 확인', 'new', null);
  assert.equal(startCodexTask(manager, second, options, run).status, 'failed');
  assert.equal(manager.get(task.id).status, 'awaitingApproval');
  approval.resolve('accept');
  await new Promise(setImmediate);
  assert.deepEqual(reports.map(taskLabel), [
    'Codex 승인 대기 중',
    'Codex 실행 중',
    'Codex 완료 · accept',
  ]);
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
    if (disconnect) session.abort();
    else decide(manager, '다른 문서 확인', 'correct', task.number);
    assert.equal(worker.aborted, true);
    pending.resolve({ status: 'completed', text: '늦은 응답' });
    await Promise.resolve();
    assert.equal(manager.get(task.id).status, 'cancelled');
    assert.equal(manager.get(task.id).result, undefined);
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

test('상태와 가능 여부는 조회만 하고 대상이 모호하거나 종료됐으면 재확인을 기다린다', () => {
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

test('바탕화면 파일 요청에는 시스템 바탕화면을 사용하고 거절 시 취소로 마친다', async () => {
  const { manager, options, reports } = codexSession();
  const task = decide(manager, '파이썬 계산기를 만들어 바탕 화면에 저장해 줘', 'new', null);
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
  assert.equal(input.cwd, options.desktop);
  assert.match(input.instruction, /현재 작업 폴더가 사용자의 바탕화면/);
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
  assert.equal(status.result, '위임 #2 · 실패');
});

test('계산기 생성이 실패한 뒤 반복해서 물어도 이전 상태 조회를 대상으로 삼지 않는다', async () => {
  const manager = createTaskManager();
  const task = decide(manager, '계산기 생성', 'new', null);
  manager.update(task.id, { status: 'running', ...plan });
  manager.update(task.id, { status: 'failed', error: '내부 오류 원문' });
  for (const text of ['지금 작업 중이야?', '아직 작업하고 있어?', '작업 진행 상황은?']) {
    const request = manager.create(text, text);
    const status = await analyzeTask(null, manager, request.id, new AbortController().signal);
    assert.equal(status.result, '위임 #1 · 실패');
    assert.equal(
      taskLabel({ ...status, statusAnswer: status.result }),
      '상태 확인 · 위임 #1 · 실패',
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

test('Codex 결과는 대화가 잠잠해진 뒤 원래 위임에 한 번만 보내고 상세 내용은 로그에 남긴다', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { feedback, sent, logs } = mockFeedback();
  const { manager, options } = codexSession();
  const task = decide(manager, '다운로드 폴더 PDF 개수', 'new', null);
  const summary = '다운로드 폴더에 PDF가 3개 있어요.';
  const text = summary + '\r\n상세 파일 목록';
  feedback.trackTask(task.id, task.delegationId);
  options.onUpdate = feedback.onTaskUpdate;
  const run = async (_, input, signal) => {
    assert.match(input.instruction, /첫 줄/);
    await input.askApproval({ kind: 'command', details: '조회 명령' }, signal);
    return { status: 'completed', text };
  };
  const running = startCodexTask(manager, task, options, run, async () => 'accept');
  feedback.send(task.delegationId, [codexReport(running)]);
  await new Promise(setImmediate);
  const report = codexReport(manager.get(task.id));
  assert.equal(report.result, text);
  feedback.onTaskUpdate(report);
  t.mock.timers.tick(500);
  feedback.waitForPause();
  t.mock.timers.tick(500);
  assert.equal(sent.length, 0);
  t.mock.timers.tick(1000);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, 'session.commentary.append');
  assert.equal(sent[0].delegation_id, task.delegationId);
  assert.equal(sent[0].content, '작업 결과\n' + summary);
  assert.equal(logs.length, 0);
  feedback.handle({
    type: 'session.commentary.appended',
    client_event_id: sent[0].event_id,
    start_ms: 3000,
  });
  assert.deepEqual(logs, ['작업 위임 #1 · 결과 안내 전달']);
  assert.equal(feedback.latestQuestion(), undefined);
});

test('분석 응답보다 빠른 완료, 즉시 실패, 승인창 취소를 순서대로 한 번씩 전달한다', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { feedback, sent } = mockFeedback();
  const first = { id: 'a', number: 1, selectedExecutor: 'codex' };
  feedback.trackTask(first.id, 'live-a');
  feedback.onTaskUpdate({ ...first, status: 'completed', result: '파일을 찾지 못했어요.' });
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
  const report = {
    id: 'old',
    number: 1,
    selectedExecutor: 'codex',
    status: 'completed',
    result: '이전 결과',
  };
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

test('긴 문장이나 코드 블록은 일부만 떼어 읽지 않고 로그를 안내한다', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { feedback, sent } = mockFeedback();
  for (const [index, result] of ['긴 설명'.repeat(200), '```python\nprint(1)'].entries()) {
    const id = String(index);
    feedback.trackTask(id, 'live-' + id);
    feedback.onTaskUpdate({
      id,
      number: index + 1,
      selectedExecutor: 'codex',
      status: 'completed',
      result,
    });
    t.mock.timers.tick(1000);
    assert.match(sent[index].content, /이벤트 로그/);
  }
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
  assert.equal(event.content, task.question);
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
  assert.equal(sent[0].content, question.question);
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

test('분석 실패와 잘못된 응답은 실행으로 이어지지 않고 오류 원문을 남기지 않는다', async () => {
  const manager = createTaskManager();
  const signal = new AbortController().signal;
  const replies = [
    () => response(correction),
    () => ({ status: 'incomplete', output_text: '' }),
    () => ({ status: 'completed', output_text: 'not JSON' }),
    () => {
      throw Object.assign(new Error('sensitive'), { status: 429 });
    },
  ];
  for (const [index, create] of replies.entries()) {
    const task = manager.create(String(index), '조회');
    const result = await analyzeTask({ responses: { create } }, manager, task.id, signal);
    assert.equal(result.status, 'failed');
    assert.doesNotMatch(result.error, /sensitive/);
    assert.equal(result.analysis, undefined);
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

test('사용자 자막이 없으면 AI 응답이나 이전 요청을 원문으로 쓰지 않는다', () => {
  const parts = [part('나', '이전 요청', 0), part('AI', '응', 500), part('나', '  ', 900)];
  assert.equal(getTaskContext(parts, 300, 1200).originalRequest, undefined);
  assert.equal(getTaskContext(parts, -1, 15000).originalRequest, undefined);
  assert.deepEqual(getTaskContext([], -1, 500).recentConversation, []);
});

test('최신 여섯 발화만 보관하고 등록 뒤에는 대화가 바뀌지 않는다', () => {
  const parts = Array.from({ length: 9 }, (_, i) => part(i % 2 ? 'AI' : '나', String(i), i * 2000));
  const context = getTaskContext(parts, -1, 17000);
  assert.equal(isTaskContext(context), true);
  const manager = createTaskManager();
  const task = manager.create('a', context.originalRequest, context.recentConversation);
  context.recentConversation[0].text = '변경';
  assert.equal(manager.create('a', '중복'), task);
  assert.equal(task.originalRequest, '8');
  assert.deepEqual(
    task.recentConversation.map((line) => line.text),
    ['2', '3', '4', '5', '6', '7'],
  );
  assert.ok(Object.isFrozen(task.recentConversation));
  assert.ok(Object.isFrozen(task.recentConversation[0]));
});

test('IPC에서 잘못된 화자, 원문, 대화 길이를 거부한다', () => {
  const line = { speaker: '나', text: '확인해 줘' };
  assert.equal(isTaskContext({ recentConversation: [] }), true);
  assert.equal(isTaskContext(null), false);
  assert.equal(isTaskContext({ originalRequest: 42, recentConversation: [] }), false);
  assert.equal(isTaskContext({ recentConversation: [{ ...line, speaker: 'system' }] }), false);
  assert.equal(isTaskContext({ recentConversation: Array(7).fill(line) }), false);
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

test('실행은 하나씩 허용하고 취소 후 늦게 도착한 결과는 무시한다', () => {
  const manager = createTaskManager();
  const a = manager.create('a');
  const b = manager.create('b');
  for (const task of [a, b]) manager.update(task.id, { status: 'analyzing' });
  manager.update(a.id, { status: 'running', ...plan });
  assert.equal(manager.update(b.id, { status: 'running', ...plan }), undefined);
  manager.update(a.id, { status: 'cancelled' });
  assert.equal(manager.update(a.id, { status: 'completed', result: '늦은 응답' }), undefined);
  assert.equal(manager.update(b.id, { status: 'running', ...plan }).status, 'running');
  manager.update(b.id, { status: 'failed', error: '폴더 없음' });
  assert.equal(manager.get(b.id).error, '폴더 없음');
  assert.equal(manager.update(b.id, { status: 'analyzing' }), undefined);
});
