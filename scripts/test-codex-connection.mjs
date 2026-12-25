import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { checkCodexLogin } from '../src/codex/index.ts';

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

function mockServer(t) {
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
  const result = checkCodexLogin('0.1.0', controller.signal);
  return { server, requests, controller, result, lookup };
}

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
