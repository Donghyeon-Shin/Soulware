export type TaskExecutor = 'codex' | 'computerUse' | 'llm';

// 상태를 바꿀 때 함께 필요한 값
export type TaskUpdate =
  | { status: 'analyzing' }
  | { status: 'clarifying'; question: string }
  | { status: 'awaitingApproval' | 'running'; executor: TaskExecutor; instruction: string }
  | { status: 'completed'; result: string }
  | { status: 'failed'; error: string }
  | { status: 'cancelled' };

export type TaskStatus = 'pending' | TaskUpdate['status'];

export type Task = Readonly<{
  id: string;
  delegationId: string;
  createdAt: number;
  status: TaskStatus;
  originalRequest?: string; // GPT-Live 위임 이벤트에는 요청 원문이 없기 때문에 Live의 Response Text 활용
  instruction?: string;
  executor?: TaskExecutor;
  question?: string;
  result?: string;
  error?: string;
}>;
