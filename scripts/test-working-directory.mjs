import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { analyzeTask } from '../src/task/analyze.ts';
import { startCodexTask } from '../src/task/codex.ts';
import { createTaskManager } from '../src/task/index.ts';
import { resolveWorkingDirectory } from '../src/task/workingDirectory.ts';

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'soulware-작업 공간-'));
  const getPath = (name) => join(root, '이동한 ' + name);
  const home = getPath('home');
  const project = join(getPath('documents'), '내 프로젝트');
  const file = join(project, '작업 목록.txt');
  const folders = [home, getPath('desktop'), getPath('documents'), project];
  for (const folder of folders) await mkdir(folder);
  await writeFile(file, '');
  t.after(async () => {
    await unlink(file);
    for (const folder of folders.reverse()) await rmdir(folder);
    await rmdir(root);
  });
  return { getPath, home, project, file };
}

test('명시한 절대 경로를 우선하고 파일을 지정하면 그 파일의 폴더에서 시작한다', async (t) => {
  const { getPath, home, project, file } = await setup(t);
  assert.equal(await resolveWorkingDirectory(project, home, getPath), project);
  assert.equal(await resolveWorkingDirectory(file, home, getPath), project);
});

test('시스템 폴더와 그 하위 경로는 사용자가 옮긴 위치를 따른다', async (t) => {
  const { getPath, project } = await setup(t);
  assert.equal(await resolveWorkingDirectory('desktop', project, getPath), getPath('desktop'));
  assert.equal(await resolveWorkingDirectory('documents/내 프로젝트', undefined, getPath), project);
});

test('지정한 위치가 없을 때만 이전 작업 위치, 사용자 홈 순으로 선택한다', async (t) => {
  const { getPath, home, project } = await setup(t);
  assert.equal(await resolveWorkingDirectory(null, project, getPath), project);
  assert.equal(await resolveWorkingDirectory(null, undefined, getPath), home);
});

test('없는 경로나 잘못된 요청을 다른 폴더로 바꿔 실행하지 않는다', async (t) => {
  const { getPath, home, project } = await setup(t);
  const missing = join(project, '없는 폴더');
  for (const path of [missing, 'documents/..', '../', 'D:폴더', '\\\\localhost\\공유']) {
    assert.equal(await resolveWorkingDirectory(path, home, getPath), undefined, path);
  }
  assert.equal(await resolveWorkingDirectory(null, missing, getPath), undefined);
});

test('원본과 저장 위치가 달라도 선택된 폴더를 실행, 프롬프트, 결과에 일관되게 쓴다', async (t) => {
  const { getPath, project } = await setup(t);
  const manager = createTaskManager();
  const signal = new AbortController().signal;
  const request = '바탕화면에서 다운로드한 자료를 문서 폴더의 내 프로젝트에 저장해 줘';
  const task = manager.create('a', request);
  const analysis = {
    intent: 'new',
    executor: 'codex',
    webSearch: false,
    screenMode: null,
    targetApp: null,
    targetAppName: null,
    windowAction: null,
    windowMove: null,
    workingDirectory: 'documents/내 프로젝트',
    summary: request,
    targetTaskNumber: null,
    answerTo: null,
    question: null,
  };
  const create = () => ({ status: 'completed', output_text: JSON.stringify(analysis) });
  const analyzed = await analyzeTask({ responses: { create } }, manager, task.id, signal);
  const done = Promise.withResolvers();
  const run = t.mock.fn(async () => ({
    status: 'completed',
    text: JSON.stringify({ result: '저장 완료', question: null, context: { files: ['자료.txt'] } }),
  }));
  startCodexTask(
    manager,
    analyzed,
    {
      version: 'test',
      signal,
      resolveCwd: (name, previous) => resolveWorkingDirectory(name, previous, getPath),
      onUpdate: done.resolve,
    },
    run,
  );
  assert.equal((await done.promise).status, 'completed');
  const [, input] = run.mock.calls[0].arguments;
  assert.equal(input.cwd, project);
  assert.ok(input.instruction.includes(JSON.stringify(project)));
  assert.deepEqual(manager.get(task.id).codexContext.files, [join(project, '자료.txt')]);
});
