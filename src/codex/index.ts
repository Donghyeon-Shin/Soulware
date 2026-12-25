import childProcess from 'node:child_process';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';
import type { CodexLoginStatus } from '../../app/lib/status/codex';
import {
  approvalResult,
  askInWindow,
  readApproval,
  type ApprovalItem,
  type AskForApproval,
} from './approval.ts';

// 기존 Codex 로그인에 필요한 환경만 전달. 앱의 OpenAI API 키는 제외
function codexEnv() {
  const env: NodeJS.ProcessEnv = {};
  for (const name of [
    'PATH',
    'SystemRoot',
    'ComSpec',
    'PATHEXT',
    'ProgramFiles',
    'ProgramData',
    'USERNAME',
    'USERPROFILE',
    'LOCALAPPDATA',
    'APPDATA',
    'TEMP',
    'TMP',
    'HOME',
    'CODEX_HOME',
  ]) {
    if (process.env[name]) env[name] = process.env[name];
  }
  return env;
}

// Windows용 Codex 앱에 포함된 CLI는 일반 터미널의 PATH에 없을 수 있음
function findWindowsCodex(root: string, signal: AbortSignal): Promise<string | undefined> {
  const powershell = join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const query = [
    '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
    "Get-AppxPackage -Name 'OpenAI.Codex' -ErrorAction Stop | " +
      "Where-Object { $_.PackageFamilyName -eq 'OpenAI.Codex_2p2nqsd0c76g0' } | " +
      'Select-Object -First 1 -ExpandProperty InstallLocation',
  ].join('; ');

  // Codex 경로 검색
  return new Promise((resolve) => {
    childProcess.execFile(
      powershell,
      ['-NoProfile', '-NonInteractive', '-Command', query],
      { env: codexEnv(), windowsHide: true, signal, timeout: 5_000, encoding: 'utf8' },
      (error, stdout) => {
        if (error) return resolve(undefined);
        const folder = stdout.trim();
        if (!isAbsolute(folder) || /[\r\n\0]/.test(folder)) return resolve(undefined);
        resolve(join(folder, 'app', 'resources', 'codex.exe'));
      },
    );
  });
}

type CodexTask = Readonly<{
  cwd: string;
  instruction: string;
  outputSchema?: object;
  askApproval?: AskForApproval;
}>;
type TurnResult =
  | { status: 'completed'; text: string; commandSucceeded: boolean }
  | { status: 'cancelled' | 'approvalRequired' };
type ServerResult = CodexLoginStatus | TurnResult;

// 로그인 확인 버튼에서는 작업을 전달하지 않아 계정 확인 후 바로 종료한다.
export async function checkCodexLogin(
  version: string,
  signal: AbortSignal,
): Promise<CodexLoginStatus> {
  const result = await requestCodex(version, signal);
  return typeof result === 'string' ? result : 'failed';
}

// 읽기 전용으로 시작하고, 추가 권한은 사용자가 검토한 범위만 허용한다.
export async function runCodexTask(version: string, task: CodexTask, signal: AbortSignal) {
  if (!isAbsolute(task.cwd) || !task.instruction.trim()) return { status: 'failed' } as const;
  const result = await requestCodex(version, signal, task);
  if (typeof result !== 'string') return result;
  return { status: result === 'chatgpt' ? 'failed' : result } as const;
}

async function requestCodex(
  version: string,
  signal: AbortSignal,
  task?: CodexTask,
): Promise<ServerResult> {
  const result = await runAppServer('codex', version, signal, task);
  // Windows용 Codex 앱 실행 파일 검색
  const root = process.env.SystemRoot;
  if (result !== 'missing' || process.platform !== 'win32' || !root) return result;
  if (signal.aborted) return { status: 'cancelled' };

  const executable = await findWindowsCodex(root, signal);
  if (signal.aborted) return { status: 'cancelled' };
  return executable ? runAppServer(executable, version, signal, task) : 'missing';
}

function runAppServer(
  executable: string,
  version: string,
  signal: AbortSignal,
  task?: CodexTask,
): Promise<ServerResult> {
  if (signal.aborted) return Promise.resolve({ status: 'cancelled' });

  return new Promise((resolve) => {
    const server = childProcess.spawn(executable, ['app-server', '--stdio'], {
      cwd: homedir(), // 조회 대상 폴더는 thread/start에서만 지정한다.
      env: codexEnv(),
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
    });

    // Codex thread 생성
    const lines = createInterface({ input: server.stdout });
    let waitingFor = 1;
    let outcome: ServerResult | undefined;
    let threadId: string | undefined;
    let turnId: string | undefined;
    let answer = '';
    let commandSucceeded = false;
    const askApproval = task?.askApproval ?? (process.versions.electron ? askInWindow : undefined);
    const items = new Map<string, ApprovalItem>();
    let pending: { id: number | string; itemId: string; controller: AbortController } | undefined;
    let killTimer: NodeJS.Timeout | undefined;
    let timeout = setTimeout(() => finish('timeout'), 10_000);
    const abort = () => finish({ status: 'cancelled' });

    function closeApproval() {
      pending?.controller.abort();
      pending = undefined;
    }

    // thread 결과
    function finish(result: ServerResult) {
      if (outcome) return;
      outcome = result;
      closeApproval();
      clearTimeout(timeout);
      if (turnId && !server.stdin.destroyed) {
        send({ id: 5, method: 'turn/interrupt', params: { threadId, turnId } });
      }
      // 표준 입력을 닫으면 App Server가 스스로 종료
      server.stdin.end();
      killTimer = setTimeout(() => server.kill(), 1_000);
    }

    server.once('close', () => {
      closeApproval();
      clearTimeout(timeout);
      clearTimeout(killTimer);
      signal.removeEventListener('abort', abort);
      resolve(outcome ?? 'failed');
    });
    signal.addEventListener('abort', abort, { once: true });
    server.on('error', (error: NodeJS.ErrnoException) => {
      finish(error.code === 'ENOENT' ? 'missing' : 'failed');
    });
    server.stdin.on('error', () => finish('failed'));
    lines.on('error', () => finish('failed'));

    function send(message: object) {
      server.stdin.write(JSON.stringify(message) + '\n');
    }

    function handleMessage(line: string) {
      const { id, method, params, result, error } = JSON.parse(line);
      // 응답 ID는 Main에서만 관리한다. 취소되거나 회수된 요청에는 답하지 않는다.
      if (method && id != null) {
        if (!task || !method.endsWith('/requestApproval')) return finish('failed');
        if (!askApproval) return finish({ status: 'approvalRequired' });
        if (
          !turnId ||
          params?.threadId !== threadId ||
          params.turnId !== turnId ||
          typeof params.itemId !== 'string' ||
          !params.itemId ||
          (typeof id !== 'string' && typeof id !== 'number')
        ) {
          return finish('failed');
        }
        if (pending?.id === id) return;
        if (pending) return finish({ status: 'approvalRequired' });
        const request = readApproval(method, params, items.get(params.itemId));
        if (!request) return finish({ status: 'approvalRequired' });
        if (request.kind === 'files') request.cwd = task.cwd;

        const controller = new AbortController();
        pending = { id, itemId: params.itemId, controller };
        askApproval(request, controller.signal)
          .then((choice) => {
            if (outcome || pending?.controller !== controller) return;
            pending = undefined;
            const decision = choice === 'decline' && request.cancelOnDecline ? 'cancel' : choice;
            send({ id, result: approvalResult(request.kind, params, decision) });
            if (decision === 'cancel') finish({ status: 'cancelled' });
          })
          .catch(() => {
            if (!controller.signal.aborted) finish('failed');
          });
        return;
      }
      // 작업 알림은 현재 스레드와 턴에 속한 것만 반영
      if (method) {
        if (!turnId || params?.threadId !== threadId) return;
        if (method === 'serverRequest/resolved' && pending && params.requestId === pending.id) {
          closeApproval();
        }
        if (method === 'item/started' && params.turnId === turnId) {
          const { item } = params;
          if (item.type === 'commandExecution' || item.type === 'fileChange') {
            items.set(item.id, item);
          }
        }
        if (method === 'item/fileChange/patchUpdated' && params.turnId === turnId) {
          const item = items.get(params.itemId);
          if (item?.type !== 'fileChange') return;
          // 검토 중인 내용이 바뀌면 이전 창의 결정으로 새 패치를 승인할 수 없음
          if (
            pending?.itemId === params.itemId &&
            JSON.stringify(item.changes) !== JSON.stringify(params.changes)
          ) {
            return finish({ status: 'approvalRequired' });
          }
          item.changes = params.changes;
        }
        if (method === 'item/completed' && params.turnId === turnId) {
          const { item } = params;
          items.delete(item.id);
          if (pending && item.id === pending.itemId) closeApproval();
          if (
            item.type === 'commandExecution' &&
            item.status === 'completed' &&
            item.exitCode === 0
          ) {
            commandSucceeded = true;
          }
          // 일부 모델은 phase를 생략. 중간 설명과 부분 응답은 제외
          if (
            item.type === 'agentMessage' &&
            (item.phase === 'final_answer' || item.phase == null)
          ) {
            answer = item.text.trim();
          }
        }
        if (method === 'turn/completed' && params.turn.id === turnId) {
          turnId = undefined;
          if (params.turn.status === 'interrupted') return finish({ status: 'cancelled' });
          if (params.turn.status !== 'completed' || !answer) return finish('failed');
          finish({ status: 'completed', text: answer, commandSucceeded });
        }
        return;
      }

      // 요청에 대한 응답은 초기화 → 계정 확인 → 스레드 생성 → 작업 시작 순서
      if (turnId || id !== waitingFor || error || !result) return finish('failed');
      if (waitingFor === 1) {
        if (typeof result.userAgent !== 'string') return finish('failed');
        waitingFor = 2;
        send({ method: 'initialized', params: {} });
        send({ id: 2, method: 'account/read', params: { refreshToken: false } });
        return;
      }
      if (waitingFor === 2) {
        // 이메일, 요금제 등 계정 정보는 저장하거나 Renderer에 보내지 않음
        const { account } = result;
        if (account === null) return finish('signedOut');
        if (typeof account?.type !== 'string') return finish('failed');
        if (account.type !== 'chatgpt') return finish('otherAuth');
        if (!task) return finish('chatgpt');

        waitingFor = 3;
        clearTimeout(timeout);
        timeout = setTimeout(() => finish('timeout'), 90_000);
        send({
          id: 3,
          method: 'thread/start',
          params: {
            cwd: task.cwd,
            ephemeral: true,
            modelProvider: 'openai',
            sandbox: 'read-only',
            approvalPolicy: 'on-request',
            approvalsReviewer: 'user',
            config: { web_search: 'disabled' },
          },
        });
        return;
      }
      if (waitingFor === 3) {
        const { thread, sandbox, approvalPolicy, approvalsReviewer } = result;
        if (
          !task ||
          typeof thread?.id !== 'string' ||
          !thread.id ||
          thread.ephemeral !== true ||
          sandbox?.type !== 'readOnly' ||
          sandbox.networkAccess !== false ||
          approvalPolicy !== 'on-request' ||
          approvalsReviewer !== 'user'
        ) {
          return finish('failed');
        }
        threadId = thread.id;
        waitingFor = 4;
        send({
          id: 4,
          method: 'turn/start',
          params: {
            threadId,
            effort: 'low',
            outputSchema: task.outputSchema,
            input: [{ type: 'text', text: task.instruction, text_elements: [] }],
          },
        });
        return;
      }
      const { turn } = result;
      if (typeof turn?.id !== 'string' || !turn.id || turn.status !== 'inProgress') {
        return finish('failed');
      }
      turnId = turn.id;
    }

    lines.on('line', (line) => {
      if (outcome) return;
      try {
        handleMessage(line);
      } catch {
        finish('failed');
      }
    });

    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'soulware', version } } });
  });
}
