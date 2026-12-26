import { randomUUID } from 'node:crypto';
import { executorLabels, taskStatusLabels } from '../../app/lib/status/taskLabels.ts';
import type { Task, TaskAnalysis, TaskReport, TaskStatus, TaskUpdate } from './types';

export const codexConcurrency = 2; // Codex 비동기 처리 가능 수 (조절 가능)

// 실행기를 호출하지 않고 처리한 위임도 배포 모드에서 음성으로 답할 수 있게 한다.
export function managerReport(task: Task): TaskReport {
  const { id, number, status, changedBy, analysis, question, result, error } = task;
  return {
    id,
    number,
    status,
    changedBy,
    question,
    error,
    selectedExecutor: status === 'analyzed' ? (analysis?.executor ?? undefined) : undefined,
    statusAnswer: status === 'completed' && analysis?.intent === 'status' ? result : undefined,
    capabilityAnswer:
      status === 'completed' && analysis?.intent === 'capability' ? result : undefined,
  };
}

// 현재 상태에서 이동할 수 있는 다음 상태
const transitions: Record<TaskStatus, TaskStatus[]> = {
  pending: ['analyzing', 'cancelled'], // 요청 접수
  analyzing: [
    'analyzed',
    'clarifying',
    'awaitingApproval',
    'running',
    'completed',
    'failed',
    'cancelled',
  ],
  analyzed: [
    'queued',
    'clarifying',
    'awaitingApproval',
    'running',
    'completed',
    'failed',
    'cancelled',
  ],
  queued: ['running', 'cancelled', 'failed'],
  clarifying: ['analyzing', 'cancelled'], // 사용자에게 의도 재확인
  awaitingApproval: ['running', 'failed', 'cancelled'], // 실행 승인 대기
  running: ['awaitingApproval', 'clarifying', 'completed', 'failed', 'cancelled'], // 작업 진행
  completed: [], // 완료
  failed: [], // 실패
  cancelled: [], // 취소
};

export function createTaskManager(onStatusChange?: () => void) {
  const tasks = new Map<string, Task>();
  const controllers = new Map<string, AbortController>();

  function list() {
    return Array.from(tasks.values()); // 모든 작업 목록 반환
  }

  function create(
    delegationId: string,
    originalRequest?: string,
    recentConversation: Task['recentConversation'] = [],
    lastResultId?: string,
  ): Task {
    if (!delegationId.trim()) throw new Error('위임 ID가 필요해요.');

    // 같은 위임 이벤트가 다시 도착해도 기존 작업을 유지
    const existing = list().find((task) => task.delegationId === delegationId);
    if (existing) return existing;

    // 같은 라이브 세션에서 실제로 실행한 작업만 대화의 단서로 사용한다.
    const last = lastResultId ? tasks.get(lastResultId) : undefined;
    const task: Task = Object.freeze({
      id: randomUUID(),
      number: tasks.size + 1,
      delegationId, // 위임 ID
      originalRequest,
      lastResultNumber:
        last?.executor && (last.status === 'completed' || last.status === 'failed')
          ? last.number
          : undefined,
      recentConversation: Object.freeze(
        recentConversation.map(({ speaker, text }) => Object.freeze({ speaker, text })),
      ),
      createdAt: Date.now(),
      status: 'pending',
    });
    tasks.set(task.id, task);
    onStatusChange?.();
    return task;
  }

  // 작업 상태 업데이트
  function update(id: string, change: TaskUpdate): Task | undefined {
    const task = tasks.get(id);
    if (!task || !transitions[task.status].includes(change.status)) return;

    const hasPlan =
      change.status === 'queued' ||
      change.status === 'awaitingApproval' ||
      change.status === 'running';
    if (hasPlan) {
      // 승인 대기 중에도 실행 자리를 유지. 대기열에 있는 작업은 세지 않음
      if (
        change.status !== 'queued' &&
        list().filter(
          (item) =>
            item.id !== id &&
            item.executor === change.executor &&
            (item.status === 'running' || item.status === 'awaitingApproval'),
        ).length >= (change.executor === 'codex' ? codexConcurrency : 1)
      )
        return;
      if (
        task.executor &&
        (task.executor !== change.executor || task.instruction !== change.instruction)
      ) {
        return;
      }
    }

    const hasResult = change.status === 'completed' || change.status === 'clarifying';
    const context = hasResult ? change.codexContext : undefined;
    // 원본 요청과 ID는 유지하고 현재 상태에 해당하는 값만 반영
    const updated: Task = Object.freeze({
      ...task,
      status: change.status,
      analysis: change.status === 'analyzed' ? Object.freeze(change.analysis) : task.analysis,
      changedBy:
        change.status === 'cancelled' && change.changedBy
          ? Object.freeze(change.changedBy)
          : undefined,
      question: change.status === 'clarifying' ? change.question : undefined,
      pendingApp: change.status === 'clarifying' ? change.pendingApp : undefined,
      executor: hasPlan ? change.executor : task.executor,
      instruction: hasPlan ? change.instruction : task.instruction,
      result: hasResult ? change.result : undefined,
      sources: change.status === 'completed' ? change.sources : undefined,
      voiceSummary: change.status === 'completed' ? change.voiceSummary : undefined,
      // 후속 작업을 위한 codex 컨텍스트 저장
      codexContext:
        context &&
        Object.freeze({
          ...context,
          files: Object.freeze([...context.files]),
          folders: Object.freeze([...context.folders]),
        }),
      error: change.status === 'failed' ? change.error : undefined,
      screenSteps: change.status === 'failed' ? change.screenSteps : undefined,
    });
    tasks.set(id, updated);
    if (!hasPlan && change.status !== 'analyzing') {
      const controller = controllers.get(id);
      controllers.delete(id);
      if (change.status === 'cancelled') controller?.abort();
    }
    onStatusChange?.();
    return updated;
  }

  function track(task: Task, session: AbortSignal) {
    const controller = new AbortController();
    controllers.set(task.id, controller);
    return { task, signal: AbortSignal.any([session, controller.signal]) };
  }

  function startAnalysis(id: string, session: AbortSignal) {
    if (session.aborted || tasks.get(id)?.status !== 'pending') return;
    const task = update(id, { status: 'analyzing' });
    if (task) return track(task, session);
  }

  // 같은 세션에서 이미 끝난 실행 결과 하나만 참조
  function followUpSource(task: Task) {
    const number = task.analysis?.targetTaskNumber;
    if (task.analysis?.intent !== 'followUp' || !number || number >= task.number) return;
    const source = list()[number - 1];
    if (source?.status === 'completed' && source.executor && source.result?.trim()) return source;
  }

  function retrySource(analysis: TaskAnalysis, currentNumber: number) {
    const target = analysis.targetTaskNumber;
    if (!target || target >= currentNumber) return;
    const source = list()[target - 1];
    if (source?.status !== 'failed') return;
    const prior = source.analysis;
    // Codex 재시도는 앱 실행에만 허용한다. 이전 파일 작업이나 명령은 반복하지 않는다.
    if (
      analysis.intent === 'retry' &&
      (analysis.executor === 'codex' || analysis.executor === 'computerUse') &&
      prior?.executor === 'codex' &&
      (prior.windowAction === 'open' || prior.windowAction === 'newWindow') &&
      prior.targetApp &&
      prior.targetAppName
    )
      return source;
    if (analysis.executor !== 'computerUse') return;
    if (prior?.executor === 'computerUse' && prior.screenMode) return source;
    // 분석에서 멈춘 요청에는 복원할 실행 계획이 없다. 이번 분석이 원문을 다시 해석한다.
    if (analysis.intent === 'retry' && !source.analysis && source.originalRequest?.trim())
      return source;
  }

  function startExecution(
    id: string,
    session: AbortSignal,
    status: 'running' | 'queued' = 'running',
  ) {
    const task = tasks.get(id);
    if (session.aborted || task?.status !== 'analyzed' || !task.analysis?.executor) return;
    const { intent, executor, summary } = task.analysis;
    if (!['new', 'correct', 'clarify', 'retry', 'followUp'].includes(intent) || !summary.trim())
      return;
    const source =
      intent === 'retry' ? retrySource(task.analysis, task.number) : followUpSource(task);
    if ((intent === 'followUp' || intent === 'retry') && !source) return;
    const planned = update(id, { status, executor, instruction: summary });
    if (planned) return { ...track(planned, session), source };
  }

  // 분석 결과가 돌아온 순간의 상태로 대상 작업을 다시 확인
  function applyAnalysis(id: string, analysis: TaskAnalysis) {
    const task = tasks.get(id);
    if (task?.status !== 'analyzing') return;
    // 번호를 생략하면 진행 중인 작업이 여러 개일 때 상태별 개수를 알려 줌
    let overview: string | undefined;
    if (analysis.intent === 'status' && analysis.targetTaskNumber === null) {
      const recent = list()
        .slice(0, task.number - 1)
        .reverse();
      const states = ['running', 'awaitingApproval', 'queued'] as const;
      const active = recent.filter((item) => states.some((status) => item.status === status));
      if (active.length > 1) {
        overview = states
          .flatMap((status) => {
            const count = active.filter((item) => item.status === status).length;
            return count ? [`${taskStatusLabels[status]} ${count}건`] : [];
          })
          .join(' · ');
      }
      const target =
        active[0] ??
        recent.find((task) => task.status === 'analyzing' || task.status === 'pending') ??
        recent.find(
          (task) =>
            task.analysis?.executor ||
            task.analysis?.intent === 'capability' ||
            task.status === 'clarifying' ||
            (!task.analysis && task.status === 'failed'),
        );
      if (!overview && target) analysis = { ...analysis, targetTaskNumber: target.number };
    }
    const waiting = analysis.answerTo === null ? undefined : list()[analysis.answerTo - 1];
    if (analysis.answerTo !== null && waiting?.status !== 'clarifying') {
      return update(id, { status: 'failed', error: '이미 처리된 확인 질문이에요.' });
    }

    if (
      analysis.executor === 'llm' &&
      ['correct', 'clarify', 'followUp'].includes(analysis.intent)
    ) {
      const number = analysis.targetTaskNumber;
      const prior = number ? list()[number - 1] : undefined;
      // Live가 직접 답한 대화에는 위임 번호가 없다. 완료된 LLM 답변을 고칠 땐 원문도 참고한다.
      if (number === null && task.recentConversation.some((line) => line.speaker === 'AI'))
        analysis = { ...analysis, intent: 'new' };
      else if (prior?.executor === 'llm' && prior.status === 'completed' && prior.result?.trim())
        analysis = { ...analysis, intent: 'followUp' };
    }

    // 원래 실행 계획만 복원하고 승인과 실행 상태는 새 작업에서 다시 확인한다.
    if (analysis.intent === 'retry') {
      const source = retrySource(analysis, task.number);
      if (!source) {
        return update(id, { status: 'clarifying', question: '어떤 작업을 다시 시도할까?' });
      }
      if (source.analysis)
        analysis = {
          ...source.analysis,
          intent: 'retry',
          answerTo: analysis.answerTo,
          targetTaskNumber: source.number,
        };
    }
    // 완료된 창 이동의 폭이나 방향을 정정하면 새 승인으로 이어갈 후속 이동이다.
    if (analysis.intent === 'correct' && analysis.windowMove && analysis.targetTaskNumber) {
      const prior = list()[analysis.targetTaskNumber - 1];
      if (
        prior?.status === 'completed' &&
        prior.analysis?.windowMove &&
        prior.analysis.targetAppName === analysis.targetAppName &&
        analysis.targetAppName
      ) {
        analysis = { ...analysis, intent: 'followUp' };
      }
    }
    // 사용자가 창 선택·모니터 이동을 마쳤다고 답한 경우 원래 작업 범위를 유지한다.
    const windowRequest = waiting?.analysis;
    if (
      analysis.intent === 'clarify' &&
      waiting?.executor === 'computerUse' &&
      analysis.targetTaskNumber === waiting.number &&
      windowRequest?.targetApp &&
      analysis.executor === 'computerUse' &&
      (!analysis.targetApp || analysis.targetApp === windowRequest.targetApp)
    ) {
      analysis = {
        ...windowRequest,
        intent: 'clarify',
        answerTo: waiting.number,
        targetTaskNumber: waiting.number,
      };
    }
    const current = update(id, { status: 'analyzed', analysis });
    if (!current) return;
    const result = overview
      ? update(id, { status: 'completed', result: overview })
      : applyIntent(current, analysis);
    if (!waiting || !result || result.status === 'cancelled') return result;
    // 대상이 이미 종료되는 등 답변을 반영하지 못했다면 기존 질문을 유지
    if (result.status === 'clarifying' && analysis.intent !== 'unknown') return result;

    // “어느 작업을 취소할까?”에 답하면 취소 대상과 질문을 남긴 위임이 다를 수 있음
    if (tasks.get(waiting.id)?.status === 'clarifying') {
      update(waiting.id, {
        status: 'cancelled',
        changedBy: { number: current.number, intent: 'clarify' },
      });
    }
    return result;
  }

  function applyIntent(current: Task, analysis: TaskAnalysis) {
    const { id } = current;
    const { intent, targetTaskNumber, question } = analysis;
    if (intent === 'new') return current;
    if (intent === 'capability') {
      const answer = analysis.capabilityAnswer?.trim();
      return answer
        ? update(id, { status: 'completed', result: answer })
        : update(id, { status: 'failed', error: '기능 문의에 대한 답변을 받지 못했어요.' });
    }
    if (intent === 'unknown') {
      return update(id, {
        status: 'clarifying',
        question: question ?? '어떤 요청인지 다시 말해 줄래?',
      });
    }

    if (intent === 'status' && targetTaskNumber === null) {
      return update(id, { status: 'completed', result: '진행 중인 작업이 없어요.' });
    }
    // 원본의 상태와 승인 내역은 변경하지 않는다.
    if (intent === 'followUp') {
      if (followUpSource(current)) return current;
      return update(id, { status: 'clarifying', question: '어떤 작업 결과를 이어서 볼까?' });
    }
    const target = list().find((task) => task.number === targetTaskNumber);
    if (!target || target.number >= current.number) {
      return update(id, { status: 'clarifying', question: '어떤 작업을 말하는 거야?' });
    }
    if (intent === 'status') {
      const executor = target.executor ?? target.analysis?.executor;
      // 분석 오류는 고정 안내 문구만 사용한다. 실행 중 나온 파일·화면 내용은 재전송하지 않는다.
      let failure;
      if (target.status === 'failed') {
        failure = executor
          ? executorLabels[executor]
          : `요청 분석 단계에서 중단되어 실행 전 · ${target.error}`;
      }
      return update(id, {
        status: 'completed',
        result: [
          `위임 #${target.number}`,
          target.status === 'completed' && target.analysis?.intent === 'capability'
            ? '가능 여부만 답변했고 실제 작업은 시작하지 않았어요.'
            : taskStatusLabels[target.status],
          target.question,
          failure,
        ]
          .filter(Boolean)
          .join(' · '),
      });
    }

    // 원래 작업은 그대로 두고 재시도 또는 정정만 새 번호로 실행한다.
    const correctCodex =
      intent === 'correct' &&
      target.executor === 'codex' &&
      (target.status === 'completed' || target.status === 'failed');
    if (
      correctCodex ||
      intent === 'retry' ||
      ((intent === 'correct' || intent === 'clarify') && retrySource(analysis, current.number))
    ) {
      // 같은 조회를 연달아 정정해도 늦게 도착한 이전 분석으로 다시 실행하지 않음
      for (const newer of list().slice(current.number).reverse()) {
        if (newer.analysis?.targetTaskNumber !== target.number || newer.status === 'clarifying')
          continue;
        const change = newer.analysis.intent;
        if (
          change === 'correct' ||
          (!correctCodex && (change === 'retry' || change === 'clarify'))
        ) {
          return update(id, {
            status: 'cancelled',
            changedBy: { number: newer.number, intent: change },
          });
        }
      }
      return current;
    }

    // 진행 중인 작업은 이번 위임이 대체. 원문과 이전 승인 내역은 옮기지 않음
    const changed = update(target.id, {
      status: 'cancelled',
      changedBy: { number: current.number, intent },
    });
    if (!changed) {
      return update(id, {
        status: 'clarifying',
        question: `위임 #${target.number}은 이미 끝났어. 어떤 작업을 말하는 거야?`,
      });
    }
    if (intent === 'cancel') {
      return update(id, { status: 'completed', result: `위임 #${target.number} 취소 처리` });
    }
    return current;
  }

  return {
    create,
    // 라이브 세션에서 실제 창이 확인된 제품명만 기억한다. 창 핸들과 PID는 재사용하지 않는다.
    verifiedApps: new Set<string>(),
    get: (id: string) => tasks.get(id),
    list,
    update,
    startAnalysis,
    applyAnalysis,
    startExecution,
  };
}
