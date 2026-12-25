export type TaskExecutor = 'codex' | 'computerUse' | 'llm';

// 이번 단계에서는 판단만 저장하고, 대상 작업에는 반영하지 않는다.
export type TaskAnalysis = Readonly<{
  intent: 'new' | 'correct' | 'clarify' | 'cancel' | 'status' | 'capability' | 'unknown';
  targetTaskNumber: number | null;
  summary: string;
  question: string | null;
}>;

// 상태를 바꿀 때 함께 필요한 값
export type TaskUpdate =
  | { status: 'analyzing' }
  | { status: 'analyzed'; analysis: TaskAnalysis }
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
  analysis?: TaskAnalysis;
  instruction?: string;
  executor?: TaskExecutor;
  question?: string;
  result?: string;
  error?: string;
}>;

export type TaskContext = Pick<Task, 'originalRequest' | 'recentConversation'>;
