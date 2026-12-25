import { randomUUID } from 'node:crypto';
import type { Task, TaskAnalysis, TaskStatus, TaskUpdate } from './types';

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
  analyzed: ['clarifying', 'awaitingApproval', 'running', 'completed', 'failed', 'cancelled'],
  clarifying: ['analyzing', 'cancelled'], // 사용자에게 의도 재확인
  awaitingApproval: ['running', 'cancelled'], // 실행 승인 대기
  running: ['completed', 'failed', 'cancelled'], // 작업 진행
  completed: [], // 완료
  failed: [], // 실패
  cancelled: [], // 취소
};

export function createTaskManager() {
  const tasks = new Map<string, Task>();
  const analyses = new Map<string, AbortController>();

  function list() {
    return Array.from(tasks.values()); // 모든 작업 목록 반환
  }

  function create(
    delegationId: string,
    originalRequest?: string,
    recentConversation: Task['recentConversation'] = [],
  ): Task {
    if (!delegationId.trim()) throw new Error('위임 ID가 필요해요.');

    // 같은 위임 이벤트가 다시 도착해도 기존 작업을 유지한다.
    const existing = list().find((task) => task.delegationId === delegationId);
    if (existing) return existing;

    // 새 작업 생성
    const task: Task = Object.freeze({
      id: randomUUID(),
      number: tasks.size + 1,
      delegationId, // 위임 ID
      originalRequest,
      recentConversation: Object.freeze(
        recentConversation.map(({ speaker, text }) => Object.freeze({ speaker, text })),
      ),
      createdAt: Date.now(),
      status: 'pending',
    });
    tasks.set(task.id, task);
    return task;
  }

  // 작업 상태 업데이트
  function update(id: string, change: TaskUpdate): Task | undefined {
    const task = tasks.get(id);
    if (!task || !transitions[task.status].includes(change.status)) return;

    // 실행 중인 작업
    if (change.status === 'running') {
      // 여러 작업을 접수해도 실행 중인 작업은 하나만 허용
      if (list().some((item) => item.status === 'running')) return;
      // 승인을 요청한 뒤 실행할 도구나 작업 내용이 바뀌면 진행하지 않음
      if (
        task.status === 'awaitingApproval' &&
        (task.executor !== change.executor || task.instruction !== change.instruction)
      ) {
        return;
      }
    }

    // 원본 요청과 ID는 유지하고 현재 상태에 해당하는 값만 반영
    const hasPlan = change.status === 'awaitingApproval' || change.status === 'running';
    const updated: Task = Object.freeze({
      ...task,
      status: change.status,
      analysis: change.status === 'analyzed' ? Object.freeze(change.analysis) : task.analysis,
      changedBy:
        change.status === 'cancelled' && change.changedBy
          ? Object.freeze(change.changedBy)
          : undefined,
      question: change.status === 'clarifying' ? change.question : undefined,
      executor: hasPlan ? change.executor : task.executor,
      instruction: hasPlan ? change.instruction : task.instruction,
      result: change.status === 'completed' ? change.result : undefined,
      error: change.status === 'failed' ? change.error : undefined,
    });
    tasks.set(id, updated);
    if (task.status === 'analyzing') {
      const controller = analyses.get(id);
      analyses.delete(id);
      if (change.status === 'cancelled') controller?.abort();
    }
    return updated;
  }

  function startAnalysis(id: string, session: AbortSignal) {
    if (session.aborted || tasks.get(id)?.status !== 'pending') return;
    const task = update(id, { status: 'analyzing' });
    if (!task) return;
    const controller = new AbortController();
    analyses.set(id, controller);
    return { task, signal: AbortSignal.any([session, controller.signal]) };
  }

  // 분석 결과가 돌아온 순간의 상태로 대상 작업을 다시 확인한다.
  function applyAnalysis(id: string, analysis: TaskAnalysis) {
    const waiting = analysis.answerTo === null ? undefined : list()[analysis.answerTo - 1];
    if (analysis.answerTo !== null && waiting?.status !== 'clarifying') {
      return update(id, { status: 'failed', error: '이미 처리된 확인 질문이에요.' });
    }

    const current = update(id, { status: 'analyzed', analysis });
    if (!current) return;
    const result = applyIntent(current, analysis);
    if (!waiting || !result) return result;
    // 대상이 이미 종료되는 등 답변을 반영하지 못했다면 기존 질문을 유지한다.
    if (result.status === 'clarifying' && analysis.intent !== 'unknown') return result;

    // “어느 작업을 취소할까?”에 답하면 취소 대상과 질문을 남긴 위임이 다를 수 있다.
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
    if (intent === 'new' || intent === 'capability') return current;
    if (intent === 'unknown') {
      return update(id, {
        status: 'clarifying',
        question: question ?? '어떤 요청인지 다시 말해 줄래?',
      });
    }

    const target = list().find((task) => task.number === targetTaskNumber);
    if (!target || target.number >= current.number) {
      return update(id, { status: 'clarifying', question: '어떤 작업을 말하는 거야?' });
    }
    if (intent === 'status') {
      return update(id, {
        status: 'completed',
        result: `위임 #${target.number} · ${target.status}`,
      });
    }

    // 정정·보충은 이번 위임이 기존 작업을 대체한다. 원문과 이전 승인 내역은 옮기지 않는다.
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

  return { create, get: (id: string) => tasks.get(id), list, update, startAnalysis, applyAnalysis };
}
