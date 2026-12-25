import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getTaskContext, isTaskContext } from '../app/lib/transcript.ts';
import { analyzeTask } from '../src/task/analyze.ts';
import { createTaskManager } from '../src/task/index.ts';

const plan = { executor: 'codex', instruction: '다운로드 폴더에서 PDF 개수 조회' };

// 실제 결제 없이 Responses API 호출 인자와 처리 결과를 확인한다.
const correction = {
  intent: 'correct',
  targetTaskNumber: 1,
  summary: '수학의 리만 가설 검색',
  question: null,
};
const response = (analysis) => ({ status: 'completed', output_text: JSON.stringify(analysis) });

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
  assert.equal(options.signal, signal);
  assert.deepEqual(JSON.parse(body.input), {
    tasks: [{ number: 1, status: 'analyzing', request: first.originalRequest }],
    originalRequest: second.originalRequest,
    recentConversation: second.recentConversation,
  });
  assert.equal(result.status, 'analyzed');
  assert.deepEqual(result.analysis, correction);
  assert.equal(manager.get(first.id).status, 'analyzing');
  finish(
    response({
      ...correction,
      intent: 'unknown',
      targetTaskNumber: null,
      question: '수학 이야기야?',
    }),
  );
  assert.equal((await pending).analysis.question, '수학 이야기야?');
  assert.equal(manager.get(second.id), result);
});

test('요청 원문이 없으면 과금 없이 재확인이 필요하다고 표시한다', async () => {
  const manager = createTaskManager();
  const task = manager.create('a');
  const result = await analyzeTask(null, manager, task.id, new AbortController().signal);
  assert.equal(result.status, 'clarifying');
  assert.ok(result.question);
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
