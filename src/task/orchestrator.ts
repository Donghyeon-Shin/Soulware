import type OpenAI from 'openai';
import { taskModelConfig } from './analyze.ts';
import type { createAppLookup } from './appLookup';
import { appNames, editionNumbers, normalizeAppName } from './appName.ts';
import { codexReport, startCodexTask, withCodexSlot, type CodexOptions } from './codex.ts';
import type { ComputerUseOutcome, setupComputerUse } from './computerUse';
import type { createTaskManager } from './index';
import { llmLiveResult, privateData } from './liveResult.ts';
import { llmReport, startLlmTask } from './llm.ts';
import type { Task, TaskReport, TaskUpdate } from './types';

type OrchestratorOptions = CodexOptions & {
  openai: OpenAI;
  computerUse: ReturnType<typeof setupComputerUse>;
  prepareLookup: ReturnType<typeof createAppLookup>;
};

// 최초 상태는 분석 응답에 포함하고 이후 진행 상황과 결과는 onUpdate로 전달한다.
export function startOrchestrator(
  manager: ReturnType<typeof createTaskManager>,
  task: Task,
  options: OrchestratorOptions,
) {
  const { openai, signal, onUpdate } = options;
  switch (task.analysis?.executor) {
    case 'computerUse': {
      const started = startComputerUseTask(manager, task, options);
      return started && { task: started, report: computerUseReport(started) };
    }
    case 'llm': {
      const started = startLlmTask(openai, manager, task, signal, onUpdate);
      return started && { task: started, report: llmReport(started) };
    }
    case 'codex': {
      const started = startCodexTask(manager, task, options);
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

// 화면 입력과 재확인을 마친 결과만 작업 상태로 반영한다.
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
  manager: ReturnType<typeof createTaskManager>,
  task: Task,
  { computerUse, prepareLaunch, prepareLookup, signal: session, onUpdate }: OrchestratorOptions,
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
  if (!started)
    return manager.update(id, {
      status: 'failed',
      error: '화면 작업을 시작할 수 없어요. 이전 작업과 현재 상태를 확인해 주세요.',
    });
  const { signal, source } = started;
  const prior = analysis.intent === 'retry' ? source : undefined;
  // 명시적으로 참조한 화면 작업의 답변만 다음 판단에 보낸다. 이전 캡처나 입력 좌표는 넘기지 않는다.
  const previousResult =
    analysis.intent === 'followUp' && source?.executor === 'computerUse'
      ? source.result
      : undefined;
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
  let screenProgress: TaskReport['screenProgress'];

  function publish(change: TaskUpdate) {
    // 이미 취소되거나 다른 발화로 대체된 위임에는 결과를 다시 보내지 않음.
    if (manager.get(id) !== current) return;
    const updated = manager.update(id, change);
    if (!updated) return;
    current = updated;
    onUpdate({ ...computerUseReport(updated), windowStatus, screenProgress });
  }

  function progress(status: 'awaitingApproval' | 'running', prepared?: string) {
    if (manager.get(id) !== current || signal.aborted) return;
    if (prepared) {
      windowStatus = prepared;
      onUpdate({ ...computerUseReport(current), windowStatus });
    } else {
      publish({ status, executor: 'computerUse', instruction: goal });
    }
  }

  // Windows에서 이름으로 찾지 못할 때만 Codex에 앱 이름을 넘긴다.
  // 기존 창에서의 작업이나 창 선택 답변으로는 새 앱을 열지 않는다.
  const { targetApp, targetAppName, windowAction, windowMove } = analysis;
  const useForeground =
    (answered?.executor === 'computerUse' || answered?.analysis?.windowAction === 'newWindow') &&
    answered.analysis?.targetApp === targetApp &&
    answered.analysis?.targetAppName === targetAppName;
  let resolveMissing;
  const names = targetApp && targetAppName ? appNames(targetApp, targetAppName) : [];
  if (targetApp && targetAppName && screenMode !== 'describe') {
    const allowLaunch = windowAction === 'prepare' && !windowMove && !useForeground;
    // 판본을 생략한 별칭은 같은 세션에서 확인한 제품에만 연결한다. 새 실행에는 쓰지 않는다.
    const missingEdition = !editionNumbers(targetApp) && names.length === 1;
    const product = normalizeAppName(targetAppName);
    if (!allowLaunch && missingEdition && manager.verifiedApps.has(product)) {
      const editions = [...manager.verifiedApps].filter(
        (name) => name.replace(/\d+$/, '') === product.replace(/\d+$/, ''),
      );
      if (editions.length > 1)
        return manager.update(id, {
          status: 'clarifying',
          question: `${targetApp}의 어떤 버전을 말하는 거야?`,
        });
      names.push(targetAppName);
    }
    resolveMissing = withCodexSlot(
      allowLaunch
        ? prepareLaunch({ names, taskNumber: number, onStatus: progress })
        : prepareLookup(missingEdition ? [targetApp, targetAppName] : names, () =>
            progress('running', `${targetApp} · Codex로 실행 중인 앱 조회`),
          ),
    );
  }
  const step = computerUse.runStep(
    {
      taskNumber: number,
      goal: moveGoal.length <= 500 ? moveGoal : goal,
      onScreen(inputs) {
        if (signal.aborted || manager.get(id) !== current) return;
        screenProgress = { model: taskModelConfig.model, inputs };
        if (inputs > 0) onUpdate({ ...computerUseReport(current), windowStatus, screenProgress });
      },
      previousResult:
        !previousMove && previousResult && !privateData.test(previousResult)
          ? previousResult.slice(0, 2400)
          : undefined,
      screenMode,
      names,
      onAppVerified() {
        if (targetAppName && names.includes(targetAppName))
          manager.verifiedApps.add(normalizeAppName(targetAppName));
      },
      windowAction,
      windowMove,
      resolveMissing,
      useForeground,
      originalRequest: task.originalRequest,
      previousRequest: prior?.originalRequest ?? answered?.originalRequest,
      previousSteps: prior?.screenSteps,
    },
    signal,
    progress,
  );
  void step.then((outcome) => {
    publish(signal.aborted ? { status: 'cancelled' } : decideTaskUpdate(outcome));
  });
  return started.task;
}
