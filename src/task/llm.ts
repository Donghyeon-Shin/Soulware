import type OpenAI from 'openai';
import type { createTaskManager } from './index';
import type { Task, TaskReport, TaskUpdate } from './types';

const instructions = [
  'Soulware의 텍스트 작업을 수행해. 작업 관리자가 정리한 요청에 따라 사용자가 원하는 결과를 바로 작성해.',
  '인용이나 번역에 필요한 표현은 사용자 원문을 참고해. 다른 언어를 요청하지 않으면 한국어로 답해.',
  '웹 검색, 로컬 파일 조회, 화면 조작은 할 수 없어. 최신 정보나 자료가 필요하면 확인하지 못한 부분을 명확히 밝혀.',
].join('\n');

export function llmReport(task: Task): TaskReport {
  const { id, number, status, result, error } = task;
  return { id, number, status, selectedExecutor: 'llm', result, error };
}

async function requestAnswer(client: OpenAI, task: Task, signal: AbortSignal): Promise<TaskUpdate> {
  try {
    const response = await client.responses.create(
      {
        model: 'gpt-6-luna',
        reasoning: { effort: 'low' },
        instructions,
        input: JSON.stringify({
          instruction: task.instruction,
          originalRequest: task.originalRequest,
        }),
        store: false,
        max_output_tokens: 2048,
      },
      { signal, timeout: 45_000, maxRetries: 0 },
    );
    const result = response.output_text?.trim();
    if (response.status === 'completed' && result) return { status: 'completed', result };
    return { status: 'failed', error: 'LLM의 답변을 끝까지 받지 못했어요.' };
  } catch (error) {
    const status = error instanceof Error && 'status' in error ? error.status : undefined;
    let message = 'LLM 요청에 실패했어요.';
    if (status === 401) message = 'OpenAI API 키를 확인해 주세요.';
    if (status === 403 || status === 404) message = 'GPT-6 Luna 사용 권한을 확인해 주세요.';
    if (status === 429) message = 'OpenAI API 사용 한도를 확인해 주세요.';
    return { status: 'failed', error: message };
  }
}

export function startLlmTask(
  client: OpenAI,
  manager: ReturnType<typeof createTaskManager>,
  task: Task,
  session: AbortSignal,
  onUpdate: (report: TaskReport) => void,
) {
  const { id } = task;
  if (task.status !== 'analyzed' || task.analysis?.executor !== 'llm' || manager.get(id) !== task)
    return;
  const started = manager.startExecution(id, session);
  if (!started) {
    if (session.aborted) return manager.update(id, { status: 'cancelled' });
    return manager.update(id, { status: 'failed', error: '다른 LLM 작업이 진행 중이에요.' });
  }

  // 먼저 실행 중 상태를 반환하고, 결과는 같은 작업의 이벤트에 반영
  const { task: running, signal } = started;
  setImmediate(async () => {
    const answer = signal.aborted ? undefined : await requestAnswer(client, running, signal);
    if (manager.get(id) !== running) return;
    const updated = manager.update(
      id,
      signal.aborted || !answer ? { status: 'cancelled' } : answer,
    );
    if (updated) onUpdate(llmReport(updated));
  });
  return running;
}
