import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import OpenAI from 'openai';
import { analyzeScreen, setupScreenAnalysis } from '../src/computerUse/analyze.ts';
import { readNavigation } from '../src/computerUse/navigation.ts';
import { createScreenPlanner } from '../src/task/screenPlanner.ts';

// 한 픽셀짜리 PNG와 모의 응답만 사용한다.
const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const image = Uint8Array.from(Buffer.from(png, 'base64')).buffer;
const signal = new AbortController().signal;

test('캡처 한 장과 질문만 보내고 실제 SDK에서 텍스트 설명을 읽는다', async (t) => {
  const fetch = t.mock.fn(async () =>
    Response.json({
      object: 'response',
      status: 'completed',
      output: [
        {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: '테스트 화면이야.' }],
        },
      ],
    }),
  );
  const client = new OpenAI({ apiKey: 'test-only', baseURL: 'https://mock.invalid/v1', fetch });
  const result = await analyzeScreen(client, image, '  어떤 화면이야? ', signal);
  assert.deepEqual(result, { answer: '테스트 화면이야.' });
  assert.equal(fetch.mock.callCount(), 1);
  const [url, init] = fetch.mock.calls[0].arguments;
  assert.equal(String(url), 'https://mock.invalid/v1/responses');
  const body = JSON.parse(init.body);
  assert.equal(body.model, 'gpt-6-luna');
  assert.equal(body.reasoning.effort, 'medium');
  assert.equal(body.store, false);
  assert.equal(body.tools, undefined);
  assert.deepEqual(body.input, [
    {
      role: 'user',
      content: [
        { type: 'input_text', text: '어떤 화면이야?' },
        { type: 'input_image', image_url: 'data:image/png;base64,' + png, detail: 'high' },
      ],
    },
  ]);
});

test('키 누락, 잘못된 캡처, 과도한 용량·질문, 요청 전 취소는 호출하지 않는다', async (t) => {
  const create = t.mock.fn();
  const client = { responses: { create } };
  for (const invalid of [
    'https://example.org',
    'file:///test',
    new ArrayBuffer(50),
    new ArrayBuffer(20 * 1024 * 1024 + 1),
  ]) {
    assert.ok((await analyzeScreen(client, invalid, '', signal)).error);
  }
  assert.ok((await analyzeScreen(null, image, '', signal)).error);
  assert.ok((await analyzeScreen(client, image, 'x'.repeat(501), signal)).error);
  assert.deepEqual(await analyzeScreen(client, image, '', AbortSignal.abort()), {
    cancelled: true,
  });
  assert.equal(create.mock.callCount(), 0);
});

test('빈 질문은 기본 설명을 요청하고 API 오류나 불완전한 답변의 원문은 노출하지 않는다', async () => {
  const inputs = [];
  const create = async (body, options) => {
    inputs.push({ body, options });
    if (inputs.length === 1) throw Object.assign(new Error('민감한 원문'), { status: 429 });
    return { status: 'incomplete', output_text: '민감한 원문' };
  };
  const client = { responses: { create } };
  assert.match((await analyzeScreen(client, image, ' ', signal)).error, /사용 한도/);
  assert.match(inputs[0].body.input[0].content[0].text, /설명/);
  assert.equal(inputs[0].options.maxRetries, 0);
  const result = await analyzeScreen(client, image, '', signal);
  assert.ok(result.error);
  assert.doesNotMatch(JSON.stringify(result), /민감한 원문/);
});

test('잘못된 화면 판단은 원문을 노출하거나 실행하지 않고 실패 원인을 구분한다', () => {
  const text = (change) =>
    JSON.stringify({
      status: 'confirm_click',
      fact: '민감한 원문',
      matched: null,
      reason: '버튼 누르기',
      windowTitle: null,
      x: 0,
      y: 0,
      scrollY: null,
      ...change,
    });
  for (const [response, cause] of [
    ['  ', /비어/],
    ['민감한 원문', /JSON으로/],
    ['null', /JSON 객체/],
    [text({ status: undefined }), /진행 상태/],
    [text({ status: '민감한 원문' }), /지원하지 않는/],
    [text({ fact: undefined }), /관찰/],
    [text({ matched: true, fact: ' ' }), /관찰/],
    [text({ matched: '민감한 원문' }), /조건 일치/],
    [text({ reason: undefined }), /판단 근거/],
    [text({ status: 'completed', reason: ' ' }), /판단 근거/],
    [text({ x: -1 }), /화면 범위/],
    [text({ status: 'scroll', scrollY: 0 }), /스크롤 거리/],
  ]) {
    const result = readNavigation(response, 1, 1);
    assert.match(result.error, cause);
    assert.doesNotMatch(result.error, /민감한 원문/);
    assert.equal(result.actions, undefined);
    assert.equal(result.status, undefined);
  }
});

test('개발 패널 한 곳에서 한 번만 실행하고 취소하거나 숨긴 뒤의 늦은 응답을 무시한다', async (t) => {
  const panel = new EventEmitter();
  const ipc = new EventEmitter();
  const handlers = {};
  ipc.handle = (name, fn) => {
    handlers[name] = fn;
  };
  panel.webContents = Object.assign(new EventEmitter(), { ipc });
  panel.isVisible = () => true;
  const pending = Promise.withResolvers();
  const create = t.mock.fn(() => pending.promise);
  const frame = {};
  setupScreenAnalysis(panel, { responses: { create } }, (event) => event === frame);
  const analyze = handlers['capture:analyze'];
  assert.deepEqual(await analyze({}, image, ''), { cancelled: true });
  assert.equal(create.mock.callCount(), 0);
  const first = analyze(frame, image, '');
  assert.match((await analyze(frame, image, '')).error, /이미/);
  const firstSignal = create.mock.calls[0].arguments[1].signal;
  ipc.emit('capture:cancel-analysis', {});
  assert.equal(firstSignal.aborted, false);
  ipc.emit('capture:cancel-analysis', frame);
  assert.equal(firstSignal.aborted, true);
  const second = analyze(frame, image, '');
  panel.emit('hide');
  assert.equal(create.mock.calls[1].arguments[1].signal.aborted, true);
  pending.resolve({ status: 'completed', output_text: '늦은 응답' });
  assert.deepEqual(await first, { cancelled: true });
  assert.deepEqual(await second, { cancelled: true });
  assert.equal(create.mock.callCount(), 2);
});

function computerCall(actions) {
  return { type: 'computer_call', status: 'completed', pending_safety_checks: [], actions };
}

test('동작 제안은 원본 한 장과 목표를 보내고 클릭과 입력을 응답 순서대로 돌려준다', async (t) => {
  const actions = [
    { type: 'click', button: 'left', x: 0, y: 0 },
    { type: 'type', text: '테스트' },
    { type: 'keypress', keys: ['ENTER'] },
  ];
  const fetch = t.mock.fn(async () =>
    Response.json({
      object: 'response',
      status: 'completed',
      output: [{ type: 'reasoning', summary: [] }, computerCall(actions)],
    }),
  );
  const client = new OpenAI({ apiKey: 'test-only', baseURL: 'https://mock.invalid/v1', fetch });
  const result = await analyzeScreen(client, image, '테스트 검색해 줘', signal, 'actions');
  assert.deepEqual(result, { actions });
  assert.equal(fetch.mock.callCount(), 1);
  const body = JSON.parse(fetch.mock.calls[0].arguments[1].body);
  assert.equal(body.model, 'gpt-6-luna');
  assert.equal(body.reasoning.effort, 'medium');
  assert.equal(body.max_output_tokens, 4096);
  assert.equal(body.store, false);
  assert.deepEqual(body.tools, [{ type: 'computer' }]);
  assert.deepEqual(body.input[0].content, [
    { type: 'input_text', text: '테스트 검색해 줘' },
    { type: 'input_image', image_url: 'data:image/png;base64,' + png, detail: 'original' },
  ]);
});

test('음성 조작은 Astra high로 한 번 판단하고 연속 동작의 순서와 호출 번호를 유지한다', async (t) => {
  const actions = [
    { type: 'click', button: 'left', x: 0, y: 0 },
    { type: 'type', text: '테스트' },
    { type: 'keypress', keys: ['ENTER'] },
  ];
  const call = { ...computerCall(actions), call_id: 'call_search' };
  const create = t.mock.fn(async () => ({ status: 'completed', output: [call] }));
  const plan = createScreenPlanner({ responses: { create } });
  const result = await plan({
    image,
    goal: '테스트 검색해 줘',
    signal,
    mode: 'operate',
    steps: [],
  });
  assert.deepEqual(result, { actions, call });
  assert.equal(create.mock.callCount(), 1);
  const [body, options] = create.mock.calls[0].arguments;
  assert.equal(body.model, 'gpt-6.3-astra');
  assert.equal(body.reasoning.effort, 'high');
  assert.equal(body.max_output_tokens, 8192);
  assert.match(body.instructions, /actions 배열/);
  assert.ok(options.timeout > 0 && options.timeout <= 75_000);
  assert.equal(options.maxRetries, 0);
});

test('같은 캡처에서 형식을 보정할 때도 화면 판단 시간은 새로 시작하지 않는다', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 });
  const create = t.mock.fn(async () => {
    t.mock.timers.tick(75_000);
    return { status: 'completed', output_text: 'bad json', output: [] };
  });
  const plan = createScreenPlanner({ responses: { create } });
  const result = await plan({ image, goal: '탭 열기', signal, mode: 'navigate', steps: [] });
  assert.match(result.error, /시간이 초과/);
  assert.equal(create.mock.callCount(), 1);
  assert.equal(create.mock.calls[0].arguments[0].tools, undefined);
});

test('잘못된 좌표, 미완성 응답, 안전 확인이 필요한 동작은 일부만 제안하지 않는다', async () => {
  const move = { type: 'move', x: 0, y: 0 };
  const call = computerCall([move]);
  const path = [
    { x: 0, y: 0 },
    { x: 0, y: 1 },
  ];
  for (const item of [
    computerCall([move, { ...move, x: 1 }]),
    computerCall([{ ...move, y: -1 }]),
    computerCall([{ ...move, x: 0.5 }]),
    computerCall([{ type: 'drag', path }]),
    computerCall([{ type: 'keypress', keys: [] }]),
    computerCall([{ type: 'unsupported' }]),
    { ...call, status: 'incomplete' },
    { ...call, pending_safety_checks: [{ id: 'check' }] },
  ]) {
    const create = async () => ({ status: 'completed', output: [item] });
    const result = await analyzeScreen({ responses: { create } }, image, '이동', signal, 'actions');
    assert.ok(result.error);
    assert.equal(result.actions, undefined);
  }
});

const screenshotCall = {
  ...computerCall([{ type: 'screenshot' }]),
  id: 'cu_test',
  call_id: 'call_screen',
};

test('캡처만 요청하면 기존 이미지를 도구 결과로 한 번 보내고 클릭 좌표를 받는다', async () => {
  const output = [{ type: 'reasoning', summary: [], encrypted_content: 'test' }, screenshotCall];
  const actions = [{ type: 'click', button: 'left', x: 0, y: 0 }];
  const requests = [];
  const fetch = async (_url, init) => {
    requests.push(JSON.parse(init.body));
    return Response.json({
      object: 'response',
      status: 'completed',
      output: requests.length === 1 ? output : [computerCall(actions)],
    });
  };
  const client = new OpenAI({ apiKey: 'test-only', baseURL: 'https://mock.invalid/v1', fetch });
  const result = await analyzeScreen(client, image, '창 닫기', signal, 'actions');
  assert.deepEqual(result, { actions });
  assert.equal(requests.length, 2);
  const [first, next] = requests;
  assert.equal(next.store, false);
  assert.equal(next.previous_response_id, undefined);
  assert.deepEqual(next.tools, first.tools);
  assert.deepEqual(next.input, [
    { role: 'user', content: '창 닫기' },
    ...output,
    {
      type: 'computer_call_output',
      call_id: 'call_screen',
      output: {
        type: 'computer_screenshot',
        image_url: first.input[0].content[1].image_url,
        detail: 'original',
      },
    },
  ]);
});

test('캡처만 반복하면 두 번에서 멈추고 그 외의 동작·안전 확인은 자동으로 이어가지 않는다', async (t) => {
  const create = t.mock.fn(async () => ({ status: 'completed', output: [screenshotCall] }));
  const client = { responses: { create } };
  const result = await analyzeScreen(client, image, '열어 줘', signal, 'actions');
  assert.match(result.error, /다시 요청/);
  assert.equal(create.mock.callCount(), 2);
  assert.equal(create.mock.calls[1].arguments[1].maxRetries, 0);
  assert.equal(create.mock.calls[1].arguments[1].signal, signal);
  for (const call of [
    { ...screenshotCall, call_id: '' },
    { ...screenshotCall, status: 'incomplete' },
    { ...screenshotCall, pending_safety_checks: [{ id: 'check' }] },
    computerCall([{ type: 'keypress', keys: ['ESC'] }, { type: 'screenshot' }]),
  ]) {
    create.mock.resetCalls();
    create.mock.mockImplementation(async () => ({ status: 'completed', output: [call] }));
    await analyzeScreen(client, image, '열어 줘', signal, 'actions');
    assert.equal(create.mock.callCount(), 1);
  }
});

test('취소한 뒤 도착한 캡처 요청은 추가 호출하지 않는다', async (t) => {
  const controller = new AbortController();
  const create = t.mock.fn(async () => {
    controller.abort();
    return { status: 'completed', output: [screenshotCall] };
  });
  const result = await analyzeScreen(
    { responses: { create } },
    image,
    '열기',
    controller.signal,
    'actions',
  );
  assert.deepEqual(result, { cancelled: true });
  assert.equal(create.mock.callCount(), 1);
});

test('빈 목표는 보내지 않고 추가 질문에 자동으로 응답하지 않는다', async (t) => {
  const create = t.mock.fn(async () => ({
    status: 'completed',
    output: [],
    output_text: '어떤 창을 열까?',
  }));
  const client = { responses: { create } };
  assert.ok((await analyzeScreen(client, image, '  ', signal, 'actions')).error);
  assert.ok((await analyzeScreen(client, image, '열어 줘', signal, 'invalid')).error);
  assert.equal(create.mock.callCount(), 0);
  const question = await analyzeScreen(client, image, '열어 줘', signal, 'actions');
  assert.match(question.answer, /어떤 창/);
  assert.equal(create.mock.callCount(), 1);
});

const click = { type: 'click', button: 'left', x: 0, y: 0 };
const type = { type: 'type', text: '예시' };
const receipt = {
  goal: '검색창에 예시 입력',
  call: { ...computerCall([click]), call_id: 'call_click', id: 'cu_click' },
  sent: [click],
  message: '왼쪽 클릭을 한 번 보냈어요.',
};

test('결과 확인은 새 화면 번호와 원래 목표를 사용하고 새 제안만 준비한다', async (t) => {
  const panel = new EventEmitter();
  const ipc = new EventEmitter();
  let analyze;
  ipc.handle = (_, handler) => {
    analyze = handler;
  };
  panel.webContents = Object.assign(new EventEmitter(), { ipc });
  panel.isVisible = () => true;
  let saved = receipt;
  const inputs = {
    cancel() {
      saved = undefined;
    },
    takeReview(id) {
      if (id !== 4) return;
      const record = saved;
      saved = undefined;
      return record;
    },
    prepare: t.mock.fn(async () => ({ id: 8, windows: ['테스트'], keyboard: '텍스트 입력' })),
  };
  const next = { ...computerCall([type]), call_id: 'call_next' };
  const create = t.mock.fn(async () => ({ status: 'completed', output: [next] }));
  setupScreenAnalysis(panel, { responses: { create } }, () => true, inputs);
  assert.ok((await analyze({}, image, '', 'review', 3)).error);
  const result = await analyze({}, image, '다른 요청', 'review', 4);
  assert.equal(result.input.id, 8);
  assert.equal(result.call, undefined);
  assert.equal(create.mock.calls[0].arguments[0].input[0].content, receipt.goal);
  const [id, png, actions, , context] = inputs.prepare.mock.calls[0].arguments;
  assert.equal(id, 4);
  assert.equal(png, image);
  assert.deepEqual(actions, [type]);
  assert.deepEqual(context, { goal: receipt.goal, call: next });
  assert.ok((await analyze({}, image, '', 'review', 4)).error);
  assert.equal(create.mock.callCount(), 1);
  assert.equal(inputs.prepare.mock.callCount(), 1);
});

test('결과 확인은 원래 호출에 새 화면 한 장을 연결하고 다음 동작 하나만 제안한다', async (t) => {
  const next = {
    ...computerCall([type, { type: 'keypress', keys: ['ENTER'] }]),
    call_id: 'call_type',
  };
  const fetch = t.mock.fn(async () =>
    Response.json({ object: 'response', status: 'completed', output: [next] }),
  );
  const client = new OpenAI({ apiKey: 'test-only', baseURL: 'https://mock.invalid/v1', fetch });
  const result = await analyzeScreen(client, image, receipt.goal, signal, 'review', receipt);
  assert.equal(result.next, true);
  assert.deepEqual(result.actions, [type]);
  assert.equal(fetch.mock.callCount(), 1);
  const body = JSON.parse(fetch.mock.calls[0].arguments[1].body);
  assert.equal(body.store, false);
  assert.equal(body.text.format.strict, true);
  assert.deepEqual(body.tools, [{ type: 'computer' }]);
  assert.deepEqual(body.input, [
    { role: 'user', content: receipt.goal },
    receipt.call,
    {
      type: 'computer_call_output',
      call_id: 'call_click',
      output: {
        type: 'computer_screenshot',
        image_url: 'data:image/png;base64,' + png,
        detail: 'original',
      },
    },
  ]);
});

test('수동 드래그는 이전 단계 목록이 없어도 실측 결과와 새 화면을 원래 도구 호출에 연결한다', async (t) => {
  const drag = {
    type: 'drag',
    path: [
      { x: 10, y: 20 },
      { x: 60, y: 20 },
    ],
  };
  const call = { ...computerCall([drag]), call_id: 'call_drag' };
  const message = '창 크기는 그대로이고 오른쪽 35px 이동했어요.';
  const create = t.mock.fn(async () => ({
    status: 'completed',
    output: [],
    output_text: JSON.stringify({ status: 'completed', reason: message }),
  }));
  const result = await analyzeScreen(
    { responses: { create } },
    image,
    '창 이동',
    signal,
    'review',
    {
      goal: '창 이동',
      sent: [drag],
      call,
      message,
    },
  );
  assert.equal(result.answer, message);
  const { input } = create.mock.calls[0].arguments[0];
  assert.match(input[1].content, /오른쪽 35px/);
  assert.deepEqual(input[2], call);
  assert.equal(input[3].call_id, call.call_id);
  assert.equal(input[3].type, 'computer_call_output');
});

test('클릭만 전송되면 입력하지 않은 문자열과 Enter는 AI 실행 기록에서 제외한다', async (t) => {
  const partial = {
    ...receipt,
    call: {
      ...receipt.call,
      actions: [click, { ...type, text: '제안뿐인문구' }, { type: 'keypress', keys: ['ENTER'] }],
    },
    message: '클릭 후 포커스를 잃었어요.',
  };
  const create = t.mock.fn(async () => ({ status: 'completed', output: [screenshotCall] }));
  const result = await analyzeScreen(
    { responses: { create } },
    image,
    receipt.goal,
    signal,
    'review',
    partial,
  );
  assert.equal(result.status, 'uncertain');
  assert.equal(create.mock.callCount(), 1);
  const [body, options] = create.mock.calls[0].arguments;
  assert.equal(options.maxRetries, 0);
  assert.equal(body.input[1].content[1].image_url, 'data:image/png;base64,' + png);
  assert.match(body.input[1].content[0].text, /click.*포커스/);
  assert.doesNotMatch(JSON.stringify(body.input), /제안뿐인문구|ENTER|computer_call_output/);
});

test('완료, 진행 불가, 확인 필요를 구분하고 불완전한 근거를 완료로 해석하지 않는다', async () => {
  for (const status of ['completed', 'blocked', 'uncertain', 'invalid']) {
    const reason = '화면에서 확인한 근거';
    const create = async () => ({
      status: 'completed',
      output: [],
      output_text: JSON.stringify({ status, reason }),
    });
    const result = await analyzeScreen(
      { responses: { create } },
      image,
      receipt.goal,
      signal,
      'review',
      receipt,
    );
    if (status === 'invalid') assert.equal(result.status, 'uncertain');
    else assert.deepEqual(result, { status, answer: reason });
    assert.equal(result.actions, undefined);
  }
});

test('실행 기록 누락, 안전 확인, 잘못된 좌표, 판단 취소 시 새 제안을 만들지 않는다', async (t) => {
  const create = t.mock.fn();
  const client = { responses: { create } };
  assert.ok((await analyzeScreen(client, image, receipt.goal, signal, 'review')).error);
  assert.equal(create.mock.callCount(), 0);
  for (const call of [
    { ...computerCall([click]), pending_safety_checks: [{ id: 'check' }] },
    computerCall([click, { ...click, x: 1 }]),
  ]) {
    create.mock.mockImplementationOnce(async () => ({ status: 'completed', output: [call] }));
    const result = await analyzeScreen(client, image, receipt.goal, signal, 'review', receipt);
    assert.ok(result.error);
    assert.equal(result.actions, undefined);
  }
  const controller = new AbortController();
  create.mock.mockImplementationOnce(async () => {
    controller.abort();
    return { status: 'completed', output: [computerCall([click])] };
  });
  const result = await analyzeScreen(
    client,
    image,
    receipt.goal,
    controller.signal,
    'review',
    receipt,
  );
  assert.deepEqual(result, { cancelled: true });
  assert.equal(create.mock.callCount(), 3);
});
