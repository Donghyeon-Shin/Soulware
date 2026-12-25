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

export type ConversationLine = Readonly<{ speaker: '나' | 'AI'; text: string }>;

export type Task = Readonly<{
  id: string;
  delegationId: string;
  createdAt: number;
  status: TaskStatus;
  originalRequest?: string; // 위임 시점의 사용자 음성 자막
  recentConversation: readonly ConversationLine[]; // 요청 직전의 대화
  instruction?: string;
  executor?: TaskExecutor;
  question?: string;
  result?: string;
  error?: string;
}>;

export type TaskContext = Pick<Task, 'originalRequest' | 'recentConversation'>;
