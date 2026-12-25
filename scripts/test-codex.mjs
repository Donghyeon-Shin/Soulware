import { mkdtempSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCodexTask } from '../src/codex/index.ts';

// 기존 ChatGPT 로그인으로 실제 Codex 작업을 한 번 실행한다.
async function countPdfs(cwd) {
  const instruction =
    '현재 폴더의 파일 목록만 셸 명령으로 직접 조회해. 다른 경로는 열지 마. ' +
    '확장자가 .pdf인 파일 개수를 대소문자 구분 없이 세고, 최종 답은 숫자만 출력해.';

  const start = performance.now();
  console.log('Codex App Server · 임시 폴더 PDF 조회 시작');
  const result = await runCodexTask(
    process.env.npm_package_version ?? '0.1.0',
    { cwd, instruction },
    new AbortController().signal,
  );
  if (result.status !== 'completed') {
    throw new Error(`Codex 작업을 완료하지 못했어요. (${result.status})`);
  }
  if (!result.commandSucceeded) throw new Error('셸에서 조회를 완료한 기록이 없어요.');
  console.log(`${((performance.now() - start) / 1000).toFixed(1)}초 · 셸 명령 실행 및 응답 완료`);
  return result.text;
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
