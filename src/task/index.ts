import { randomUUID } from 'node:crypto';
import type { Task, TaskStatus, TaskUpdate } from './types';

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
      question: change.status === 'clarifying' ? change.question : undefined,
      executor: hasPlan ? change.executor : task.executor,
      instruction: hasPlan ? change.instruction : task.instruction,
      result: change.status === 'completed' ? change.result : undefined,
      error: change.status === 'failed' ? change.error : undefined,
    });
    tasks.set(id, updated);
    return updated;
  }

  return { create, get: (id: string) => tasks.get(id), list, update }; // 작업 관리 함수 반환
}
