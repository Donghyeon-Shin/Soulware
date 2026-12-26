import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import OpenAI from 'openai';
import { analyzeScreen, setupScreenAnalysis } from '../src/computerUse/analyze.ts';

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
  assert.equal(body.store, false);
  assert.deepEqual(body.tools, [{ type: 'computer' }]);
  assert.deepEqual(body.input[0].content, [
    { type: 'input_text', text: '테스트 검색해 줘' },
    { type: 'input_image', image_url: 'data:image/png;base64,' + png, detail: 'original' },
  ]);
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
