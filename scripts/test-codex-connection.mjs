import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { checkCodexLogin, runCodexTask } from '../src/codex/index.ts';

// 실제 로그인이나 모델 호출 없이 App Server의 입출력을 재현
function createServer() {
  const server = new EventEmitter();
  server.stdin = new PassThrough();
  server.stdout = new PassThrough();
  const requests = [];
  server.stdin.on('data', (line) => requests.push(JSON.parse(line)));
  server.stdin.once('finish', () => server.emit('close', 0));
  return { server, requests };
}

function mockServer(t, task) {
  const { server, requests } = createServer();
  const lookup = t.mock.method(childProcess, 'execFile', (_, args, options, callback) => {
    callback(null, '');
  });
  t.mock.method(childProcess, 'spawn', (command, args, options) => {
    assert.equal(command, 'codex');
    assert.deepEqual(args, ['app-server', '--stdio']);
    assert.equal(options.windowsHide, true);
    assert.equal(options.env.OPENAI_API_KEY, undefined);
    assert.equal(options.env.CODEX_API_KEY, undefined);
    return server;
  });
  const controller = new AbortController();
  const result = task
    ? runCodexTask('0.1.0', task, controller.signal)
    : checkCodexLogin('0.1.0', controller.signal);
  return { server, requests, controller, result, lookup };
}

const task = { cwd: process.cwd(), instruction: 'PDF 개수를 세어 줘' };
const thread = {
  thread: { id: 'thread-1', ephemeral: true },
  sandbox: { type: 'readOnly', networkAccess: false },
  approvalPolicy: 'on-request',
  approvalsReviewer: 'user',
};

function startTask(t, account = { type: 'chatgpt' }) {
  const mock = mockServer(t, task);
  const emit = (message) => mock.server.stdout.write(JSON.stringify(message) + '\n');
  emit({ id: 1, result: { userAgent: 'codex' } });
  emit({ id: 2, result: { account } });
  return { ...mock, emit };
}

function startTurn(t) {
  const mock = startTask(t);
  const { emit } = mock;
  emit({ id: 3, result: thread });
  emit({ id: 4, result: { turn: { id: 'turn-1', status: 'inProgress' } } });
  const item = (item, turnId = 'turn-1') =>
    emit({ method: 'item/completed', params: { threadId: 'thread-1', turnId, item } });
  const complete = (status, threadId = 'thread-1') =>
    emit({ method: 'turn/completed', params: { threadId, turn: { id: 'turn-1', status } } });
  return { ...mock, item, complete };
}

test('임시 읽기 전용 스레드에서 해당 작업의 최종 답만 완료 시점에 반환한다', async (t) => {
  const { server, requests, result, item, complete } = startTurn(t);
  assert.equal(requests[3].method, 'thread/start');
  assert.equal(requests[3].params.cwd, task.cwd);
  assert.equal(requests[3].params.ephemeral, true);
  assert.equal(requests[3].params.sandbox, 'read-only');
  assert.equal(requests[3].params.approvalsReviewer, 'user');
  assert.equal(requests[3].params.config.web_search, 'disabled');
  assert.equal(requests[4].method, 'turn/start');
  assert.equal(requests[4].params.threadId, 'thread-1');
  assert.equal(requests[4].params.input[0].text, task.instruction);
  item({ type: 'agentMessage', phase: 'commentary', text: '찾아볼게' });
  item({ type: 'commandExecution', status: 'completed', exitCode: 0 });
  item({ type: 'agentMessage', phase: 'final_answer', text: ' 2\n' });
  item({ type: 'agentMessage', phase: 'final_answer', text: '3' }, 'turn-2');
  complete('completed', 'thread-2');
  assert.equal(server.stdin.writableEnded, false);
  complete('completed');
  assert.deepEqual(await result, { status: 'completed', text: '2', commandSucceeded: true });
  assert.equal(requests.length, 5);
});

test('ChatGPT 로그인이 아니면 작업 요청을 보내지 않는다', async (t) => {
  const { requests, result } = startTask(t, { type: 'apiKey' });
  assert.deepEqual(await result, { status: 'otherAuth' });
  assert.equal(requests.length, 3);
});

test('서버가 쓰기 권한을 부여하면 작업을 시작하지 않는다', async (t) => {
  const { requests, result, emit } = startTask(t);
  emit({ id: 3, result: { ...thread, sandbox: { type: 'workspaceWrite' } } });
  assert.deepEqual(await result, { status: 'failed' });
  assert.equal(requests.length, 4);
});

test('중간 설명과 부분 답변만 있으면 완료로 처리하지 않는다', async (t) => {
  const { result, item, complete } = startTurn(t);
  item({ type: 'agentMessage', phase: 'commentary', text: '확인 중' });
  item({ type: 'agentMessage', phase: 'partial_answer', text: '1' });
  complete('completed');
  assert.deepEqual(await result, { status: 'failed' });
});

test('phase가 없는 모델도 마지막 답변과 명령 성공 여부를 구분한다', async (t) => {
  const { result, item, complete } = startTurn(t);
  item({ type: 'agentMessage', text: '확인할게' });
  item({ type: 'commandExecution', status: 'failed', exitCode: 1 });
  item({ type: 'agentMessage', text: '조회 실패' });
  complete('completed');
  assert.deepEqual(await result, {
    status: 'completed',
    text: '조회 실패',
    commandSucceeded: false,
  });
});

test('최종 답을 받은 후에도 턴이 실패하면 답을 버린다', async (t) => {
  const { result, item, complete } = startTurn(t);
  item({ type: 'agentMessage', phase: 'final_answer', text: '2' });
  complete('failed');
  assert.deepEqual(await result, { status: 'failed' });
});

test('승인 요청은 허용하지 않고 현재 턴을 중단한다', async (t) => {
  const { result, requests, emit } = startTurn(t);
  emit({ id: 7, method: 'item/commandExecution/requestApproval' });
  assert.deepEqual(await result, { status: 'approvalRequired' });
  assert.deepEqual(requests.slice(5), [
    { id: 5, method: 'turn/interrupt', params: { threadId: 'thread-1', turnId: 'turn-1' } },
  ]);
});

test('작업을 취소한 다음 늦게 들어온 완료 이벤트는 무시한다', async (t) => {
  const { result, requests, controller, item, complete } = startTurn(t);
  controller.abort();
  item({ type: 'agentMessage', phase: 'final_answer', text: '2' });
  complete('completed');
  assert.deepEqual(await result, { status: 'cancelled' });
  assert.equal(requests.at(-1).method, 'turn/interrupt');
});

test('로그인 확인이 끝나면 작업 제한 시간 90초를 적용한다', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { result, requests, server } = startTurn(t);
  t.mock.timers.tick(89_999);
  assert.equal(server.stdin.writableEnded, false);
  t.mock.timers.tick(1);
  assert.deepEqual(await result, { status: 'timeout' });
  assert.equal(requests.at(-1).method, 'turn/interrupt');
});

test('초기화 후 계정 유형만 확인하고 스레드나 작업을 만들지 않는다', async (t) => {
  const { server, requests, result, lookup } = mockServer(t);
  assert.deepEqual(
    requests.map((item) => item.method),
    ['initialize'],
  );
  server.stdout.write('{"method":"account/updated"}\n{"id":1,"res');
  server.stdout.write('ult":{"userAgent":"codex"}}\n');
  assert.deepEqual(requests.slice(1), [
    { method: 'initialized', params: {} },
    { id: 2, method: 'account/read', params: { refreshToken: false } },
  ]);
  server.stdout.write('{"id":2,"result":{"account":{"type":"chatgpt","email":"private"}}}\n');
  assert.equal(await result, 'chatgpt');
  assert.equal(server.stdin.writableEnded, true);
  assert.equal(requests.length, 3);
  assert.equal(lookup.mock.callCount(), 0);
});

for (const [type, expected] of [
  [null, 'signedOut'],
  ['apiKey', 'otherAuth'],
]) {
  test(`ChatGPT 로그인이 아닌 계정은 구분한다 (${expected})`, async (t) => {
    const { server, result } = mockServer(t);
    server.stdout.write('{"id":1,"result":{"userAgent":"codex"}}\n');
    server.stdout.write(JSON.stringify({ id: 2, result: { account: type && { type } } }) + '\n');
    assert.equal(await result, expected);
  });
}

test('승인 요청에 응답하지 않고 연결 검사를 종료한다', async (t) => {
  const { server, requests, result } = mockServer(t);
  server.stdout.write('{"id":1,"method":"item/commandExecution/requestApproval"}\n');
  assert.equal(await result, 'failed');
  assert.equal(requests.length, 1);
});

test('초기화 전에 도착한 계정 응답을 로그인 성공으로 처리하지 않는다', async (t) => {
  const { server, result } = mockServer(t);
  server.stdout.write('{"id":2,"result":{"account":{"type":"chatgpt"}}}\n');
  assert.equal(await result, 'failed');
});

test('응답이 없으면 입력을 닫고, 종료하지 않는 서버만 강제로 중단한다', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { server, result } = mockServer(t);
  server.stdin.removeAllListeners('finish');
  server.kill = t.mock.fn(() => server.emit('close', null));
  t.mock.timers.tick(10_000);
  assert.equal(server.stdin.writableEnded, true);
  assert.equal(server.kill.mock.callCount(), 0);
  t.mock.timers.tick(1_000);
  assert.equal(await result, 'timeout');
  assert.equal(server.kill.mock.callCount(), 1);
});

test('CLI가 설치되지 않았을 때와 창이 닫혔을 때의 처리를 구분한다', async (t) => {
  const missing = mockServer(t);
  missing.server.emit('error', Object.assign(new Error(), { code: 'ENOENT' }));
  assert.equal(await missing.result, 'missing');
  const closed = mockServer(t);
  closed.controller.abort();
  assert.equal(await closed.result, 'failed');
  assert.equal(closed.server.stdin.writableEnded, true);
});

test(
  'Windows PATH에 CLI가 없으면 설치된 앱의 실행 파일로 한 번 재시도한다',
  {
    skip: process.platform !== 'win32',
  },
  async (t) => {
    const folder = 'D:\\Program Files\\WindowsApps\\OpenAI.Codex_test';
    const { server, lookup, result } = mockServer(t);
    lookup.mock.mockImplementation((powershell, args, options, callback) => {
      assert.ok(powershell.endsWith('powershell.exe'));
      assert.match(args.at(-1), /Get-AppxPackage/);
      assert.equal(options.windowsHide, true);
      assert.equal(options.env.OPENAI_API_KEY, undefined);
      callback(null, folder + '\r\n');
    });
    const retry = createServer();
    childProcess.spawn.mock.mockImplementation((command, args, options) => {
      assert.equal(command, join(folder, 'app', 'resources', 'codex.exe'));
      assert.deepEqual(args, ['app-server', '--stdio']);
      assert.equal(options.shell, undefined);
      setImmediate(() => {
        retry.server.stdout.write('{"id":1,"result":{"userAgent":"codex"}}\n');
        retry.server.stdout.write('{"id":2,"result":{"account":{"type":"chatgpt"}}}\n');
      });
      return retry.server;
    });
    server.emit('error', Object.assign(new Error(), { code: 'ENOENT' }));
    assert.equal(await result, 'chatgpt');
    assert.equal(lookup.mock.callCount(), 1);
    assert.equal(childProcess.spawn.mock.callCount(), 2);
  },
);
