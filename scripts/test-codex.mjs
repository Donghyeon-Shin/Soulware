import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

// 앱의 API 키를 넘기지 않고 기존 ChatGPT 로그인만 사용
const env = {};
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

const options = { env, windowsHide: true, timeout: 90_000 };
const login = spawnSync('codex', ['login', 'status'], { ...options, encoding: 'utf8' });
if (login.error) throw login.error;
if (login.status !== 0 || !/logged in using chatgpt/i.test(login.stdout + login.stderr)) {
  throw new Error('codex login으로 ChatGPT에 먼저 로그인해 주세요.');
}

async function countPdfs(folder) {
  const start = performance.now();
  const elapsed = () => `${((performance.now() - start) / 1000).toFixed(1)}초`;
  const child = spawn(
    'codex',
    [
      'exec',
      '--json',
      '--ephemeral', // 채팅 세션 종료 시 모든 데이터 삭제
      '--sandbox',
      'read-only', // 파일 시스템 접근 제한
      '--skip-git-repo-check', // Git 저장소 확인 건너뛰기
      '--cd',
      folder,
      '--effort',
      'low',
      '--web-search',
      'disabled',
      '-',
    ],
    { ...options, stdio: ['pipe', 'pipe', 'ignore'] },
  );
  const closed = once(child, 'close');
  child.stdin.end(
    '현재 폴더의 파일 목록만 셸 명령으로 직접 조회해. 다른 경로는 열지 마. ' +
      '확장자가 .pdf인 파일 개수를 대소문자 구분 없이 세고, 최종 답은 숫자만 출력해.',
  );

  // 중간 답변과 실제 명령 실행을 구분하고, 마지막 답변만 결과로 사용
  let queried = false;
  let answer;
  let completed = false;
  for await (const line of createInterface({ input: child.stdout })) {
    const { type, item } = JSON.parse(line);
    if (type === 'turn.started') console.log(elapsed(), 'Codex 작업 시작');
    if (type === 'item.started' && item.type === 'command_execution') {
      console.log(elapsed(), '파일 조회 시작');
    }
    if (type === 'turn.completed') completed = true;
    if (type !== 'item.completed') continue;
    if (item.type === 'command_execution' && item.exit_code === 0) {
      queried = true;
      console.log(elapsed(), '파일 조회 완료');
    }
    if (item.type === 'agent_message') answer = item.text.trim();
  }
  const [code, signal] = await closed;
  if (signal) throw new Error(`Codex 실행이 ${elapsed()} 후 중단됐어요.`);
  if (code !== 0 || !completed) {
    throw new Error('Codex 작업이 완료되지 않았어요. 로그인 상태와 네트워크를 확인해 주세요.');
  }
  if (!queried) throw new Error('Codex가 셸에서 조회를 완료한 기록이 없어요.');
  console.log(elapsed(), 'Codex 응답 완료');
  return answer;
}

// 실제 다운로드 폴더 대신 빈 샘플 파일만 만듦
const folder = mkdtempSync(join(tmpdir(), 'soulware-codex-'));
const files = ['report.pdf', 'Guide.PDF', 'report.pdf.txt'];
try {
  for (const file of files) writeFileSync(join(folder, file), '');
  const answer = await countPdfs(folder);
  if (answer !== '2') throw new Error('PDF 개수 검증에 실패했어요.');
  console.log(`결과 검증 성공 · PDF ${answer}개`);
} finally {
  for (const file of files) rmSync(join(folder, file), { force: true });
  try {
    rmdirSync(folder);
  } catch (error) {
    if (error.code !== 'EBUSY') throw error;
    console.warn('임시 폴더가 사용 중이라 빈 폴더만 남았어요.');
  }
}
