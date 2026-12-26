import type OpenAI from 'openai';
import { codexReport, startCodexTask } from './codex.ts';
import type { ComputerUseOutcome, setupComputerUse } from './computerUse';
import type { createTaskManager } from './index';
import { llmLiveResult } from './liveResult.ts';
import { llmReport, startLlmTask } from './llm.ts';
import type { Task, TaskReport, TaskUpdate } from './types';

type OrchestratorOptions = {
  openai: OpenAI;
  computerUse: ReturnType<typeof setupComputerUse>;
  version: string;
  resolveCwd: (requested: string | null, previous?: string) => Promise<string | undefined>;
  signal: AbortSignal;
  onUpdate: (report: TaskReport) => void;
};

// 최초 상태는 분석 응답에 포함하고 이후 진행 상황과 결과는 onUpdate로 전달한다.
export function startOrchestrator(
  manager: ReturnType<typeof createTaskManager>,
  task: Task,
  options: OrchestratorOptions,
) {
  const { openai, computerUse, version, resolveCwd, signal, onUpdate } = options;
  switch (task.analysis?.executor) {
    case 'computerUse': {
      const started = startComputerUseTask(computerUse, manager, task, signal, onUpdate);
      return started && { task: started, report: computerUseReport(started) };
    }
    case 'llm': {
      const started = startLlmTask(openai, manager, task, signal, onUpdate);
      return started && { task: started, report: llmReport(started) };
    }
    case 'codex': {
      const started = startCodexTask(manager, task, { version, resolveCwd, signal, onUpdate });
      return started && { task: started, report: codexReport(started) };
    }
  }
}

function computerUseReport(task: Task): TaskReport {
  const { id, number, status, result, error, question } = task;
  return {
    id,
    number,
    status,
    selectedExecutor: 'computerUse',
    sourceTaskNumber:
      task.analysis?.intent === 'retry' ? (task.analysis.targetTaskNumber ?? undefined) : undefined,
    result,
    error,
    question,
    liveResult: llmLiveResult(task),
  };
}

// 지금은 화면 작업 한 단계로 위임을 마친다. 복구나 다음 단계의 판단은 Orchestrator에서 진행.
function decideTaskUpdate(outcome: ComputerUseOutcome): TaskUpdate {
  switch (outcome.kind) {
    case 'done':
      return { status: 'completed', result: outcome.result };
    case 'blocked':
      return { status: 'failed', error: outcome.error, screenSteps: outcome.screenSteps };
    case 'ask':
      return { status: 'clarifying', question: outcome.question };
    case 'denied':
    case 'cancelled':
      return { status: 'cancelled' };
  }
}

function startComputerUseTask(
  computerUse: ReturnType<typeof setupComputerUse>,
  manager: ReturnType<typeof createTaskManager>,
  task: Task,
  session: AbortSignal,
  onUpdate: (report: TaskReport) => void,
) {
  const { id, number, analysis } = task;
  if (
    task.status !== 'analyzed' ||
    manager.get(id) !== task ||
    analysis?.executor !== 'computerUse'
  )
    return;
  if (session.aborted) return manager.update(id, { status: 'cancelled' });
  const { summary: goal, screenMode } = analysis;
  if (!screenMode || goal.length > 500 || !goal.trim())
    return manager.update(id, { status: 'failed', error: '화면 작업의 목표를 확인해 주세요.' });

  if (!computerUse.canStart())
    return manager.update(id, {
      status: 'failed',
      error: '먼저 진행 중인 화면 작업을 마치거나 취소해 주세요.',
    });
  const started = manager.startExecution(id, session);
  if (!started) return;
  const { signal, source } = started;
  const prior = analysis.intent === 'retry' ? source : undefined;
  // 같은 앱의 추가 이동에만 앞서 Windows에서 확인한 이동 방향과 거리를 알려 준다.
  const previousMove =
    analysis.intent === 'followUp' &&
    analysis.windowMove &&
    analysis.targetAppName &&
    source?.analysis?.windowMove &&
    source.analysis.targetAppName === analysis.targetAppName
      ? source.result
      : undefined;
  const moveGoal = previousMove ? `${goal}\n직전 이동 결과 (참고용) · ${previousMove}` : goal;
  const answered =
    analysis.intent === 'clarify' &&
    analysis.answerTo === analysis.targetTaskNumber &&
    analysis.answerTo
      ? manager.list()[analysis.answerTo - 1]
      : undefined;
  let current = started.task;
  let windowStatus: string | undefined;

  function publish(change: TaskUpdate) {
    // 이미 취소되거나 다른 발화로 대체된 위임에는 결과를 다시 보내지 않음.
    if (manager.get(id) !== current) return;
    const updated = manager.update(id, change);
    if (!updated) return;
    current = updated;
    onUpdate({ ...computerUseReport(updated), windowStatus });
  }

  const step = computerUse.runStep(
    {
      taskNumber: number,
      goal: moveGoal.length <= 500 ? moveGoal : goal,
      screenMode,
      targetApp: analysis.targetApp,
      targetAppName: analysis.targetAppName,
      windowAction: analysis.windowAction,
      windowMove: analysis.windowMove,
      useForeground:
        answered?.executor === 'computerUse' &&
        answered.analysis?.targetApp === analysis.targetApp &&
        answered.analysis?.targetAppName === analysis.targetAppName,
      originalRequest: task.originalRequest,
      previousRequest: prior?.originalRequest ?? answered?.originalRequest,
      previousSteps: prior?.screenSteps,
    },
    signal,
    (status, prepared) => {
      if (prepared) {
        windowStatus = prepared;
        onUpdate({ ...computerUseReport(current), windowStatus });
      } else {
        publish({ status, executor: 'computerUse', instruction: goal });
      }
    },
  );
  void step.then((outcome) => {
    publish(signal.aborted ? { status: 'cancelled' } : decideTaskUpdate(outcome));
  });
  return started.task;
}
