import childProcess from 'node:child_process';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';
import type { CodexLoginStatus } from '../../app/lib/status/codex';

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

export async function checkCodexLogin(
  version: string,
  signal: AbortSignal,
): Promise<CodexLoginStatus> {
  // App Server 연결 확인
  const status = await probeLogin('codex', version, signal);
  // Windows용 Codex 앱 실행 파일 검색
  const root = process.env.SystemRoot;
  if (status !== 'missing' || process.platform !== 'win32' || !root) return status;
  if (signal.aborted) return 'failed';

  const executable = await findWindowsCodex(root, signal); // system root 경로에 없으면 직접 검색
  if (signal.aborted) return 'failed';
  return executable ? probeLogin(executable, version, signal) : 'missing';
}

// 연결 검사만 수행. 대화 스레드나 작업을 만들지 않음
function probeLogin(
  executable: string,
  version: string,
  signal: AbortSignal,
): Promise<CodexLoginStatus> {
  if (signal.aborted) return Promise.resolve('failed');

  return new Promise((resolve) => {
    const server = childProcess.spawn(executable, ['app-server', '--stdio'], {
      cwd: homedir(),
      env: codexEnv(),
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    const lines = createInterface({ input: server.stdout });
    let waitingFor = 1;
    let status: CodexLoginStatus | undefined;
    let killTimer: NodeJS.Timeout | undefined;
    const timeout = setTimeout(() => finish('timeout'), 10_000);
    const abort = () => finish('failed');

    // 연결 결과 반환
    function finish(result: CodexLoginStatus) {
      if (status) return;
      status = result;
      clearTimeout(timeout);
      // 표준 입력을 닫으면 App Server가 스스로 종료
      server.stdin.end();
      killTimer = setTimeout(() => server.kill(), 1_000);
    }

    server.once('close', () => {
      clearTimeout(timeout);
      clearTimeout(killTimer);
      signal.removeEventListener('abort', abort);
      resolve(status ?? 'failed');
    });
    signal.addEventListener('abort', abort, { once: true });
    server.on('error', (error: NodeJS.ErrnoException) => {
      finish(error.code === 'ENOENT' ? 'missing' : 'failed');
    });
    server.stdin.on('error', abort);
    lines.on('error', abort);

    function send(message: object) {
      server.stdin.write(JSON.stringify(message) + '\n');
    }

    lines.on('line', (line) => {
      if (status) return;
      try {
        const message = JSON.parse(line);
        // 알림은 건너뛰고, 승인 등 서버가 보낸 요청에는 응답하지 않고 종료
        if (message.method) {
          if (message.id != null) finish('failed');
          return;
        }
        if (message.id !== waitingFor || message.error || !message.result) return finish('failed');
        if (waitingFor === 1) {
          if (typeof message.result.userAgent !== 'string') return finish('failed');
          waitingFor = 2;
          send({ method: 'initialized', params: {} });
          send({ id: 2, method: 'account/read', params: { refreshToken: false } });
          return;
        }
        // 이메일, 요금제 등 계정 정보는 저장하거나 Renderer에 보내지 않음
        const { account } = message.result;
        if (account === null) return finish('signedOut');
        if (typeof account?.type !== 'string') return finish('failed');
        finish(account.type === 'chatgpt' ? 'chatgpt' : 'otherAuth');
      } catch {
        finish('failed');
      }
    });

    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'soulware', version } } });
  });
}
