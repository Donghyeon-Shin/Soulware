import type { ScreenStep } from '../computerUse/navigation';

export type TaskExecutor = 'codex' | 'computerUse' | 'llm';

// offsets는 본문에서 이 출처의 인용 번호가 들어갈 위치다.
export type WebSource = Readonly<{ title: string; url: string; offsets: readonly number[] }>;

// 작업 관리자가 판단한 발화의 의도, 대상, 추천 도구
export type TaskAnalysis = Readonly<{
  intent:
    | 'new'
    | 'correct'
    | 'clarify'
    | 'retry' // 실패한 앱 실행이나 화면 작업을 같은 목표로 다시 시도할 때
    | 'followUp' // 이미 완료된 작업의 결과를 참조할 때
    | 'cancel'
    | 'status'
    | 'capability'
    | 'unknown';
  answerTo: number | null; // 답변한 확인 질문의 위임 번호
  targetTaskNumber: number | null; // retry는 실패한 작업, followUp은 결과를 참조할 완료 작업 번호
  summary: string;
  capabilityAnswer: string | null; // 기능 문의에만 작업 관리자가 직접 작성하는 답변
  executor: TaskExecutor | null; // 도구 선택만으로 실행 계획이나 승인이 생기지 않는다.
  webSearch: boolean;
  screenMode: 'describe' | 'navigate' | 'actions' | null; // 화면 설명, 읽기 전용 탐색, 승인 후 조작
  targetApp: string | null; // 사용자가 직접 말하거나 확인 질문에서 확정한 앱 이름
  targetAppName: string | null; // 실행 중인 앱의 파일명·제품명과 대조할 이름
  windowAction: 'open' | 'newWindow' | 'prepare' | 'show' | 'minimize' | 'close' | null;
  windowMove: 'left' | 'right' | 'up' | 'down' | 'any' | null; // 창 자체를 상대적으로 옮기는 단일 요청
  workingDirectory: string | null; // 명시된 작업 위치. 실제 경로는 Main에서 확인한다.
  question: string | null;
}>;

// 경로와 목록은 현재 라이브 세션의 Main에 보관하고 후속 작업 판단에는 summary만 전달한다.
export type CodexContext = Readonly<{
  cwd: string;
  summary: string;
  files: readonly string[];
  folders: readonly string[];
}>;

// 상태를 바꿀 때 함께 필요한 값
export type TaskUpdate =
  | { status: 'analyzing' }
  | { status: 'analyzed'; analysis: TaskAnalysis }
  | {
      status: 'clarifying';
      question: string;
      result?: string;
      codexContext?: CodexContext;
      pendingApp?: TaskAnalysis;
    }
  | {
      status: 'queued' | 'awaitingApproval' | 'running'; // 실행 대기 (병렬 처리 시), 승인 대기, 실행 중
      executor: TaskExecutor;
      instruction: string;
    }
  | {
      status: 'completed';
      result: string;
      sources?: readonly WebSource[];
      voiceSummary?: string;
      codexContext?: CodexContext;
    }
  | { status: 'failed'; error: string; screenSteps?: readonly ScreenStep[] }
  | { status: 'cancelled'; changedBy?: TaskChange };

export type TaskChange = Readonly<{
  number: number;
  intent: 'correct' | 'clarify' | 'retry' | 'cancel';
}>;

export type TaskStatus = 'pending' | TaskUpdate['status'];

export type ConversationLine = Readonly<{ speaker: '나' | 'AI'; text: string }>;

export type Task = Readonly<{
  id: string;
  number: number; // 같은 세션 안에서 GPT와 화면이 공유하는 위임 번호
  delegationId: string;
  createdAt: number;
  status: TaskStatus;
  originalRequest?: string; // 위임 시점의 사용자 음성 자막
  recentConversation: readonly ConversationLine[]; // 요청 직전의 대화
  lastResultNumber?: number; // 발화 전에 Live가 수신한 최근 실행 결과. 대상 선택의 단서로만 사용
  analysis?: TaskAnalysis;
  changedBy?: TaskChange;
  instruction?: string;
  executor?: TaskExecutor;
  question?: string;
  pendingApp?: TaskAnalysis; // 앱 확인을 기다리는 동안만 보관하는 원래 요청
  result?: string;
  sources?: readonly WebSource[];
  voiceSummary?: string;
  codexContext?: CodexContext;
  screenSteps?: readonly ScreenStep[]; // 실패한 화면 작업의 관찰과 입력 종류만 세션 안에 보관
  error?: string;
}>;

export type TaskContext = Pick<Task, 'originalRequest' | 'recentConversation'> & {
  lastResultId?: string;
};

// content만 바로 말하고, details는 같은 대화에서 이어지는 질문에 참고
export type LiveResult = { content: string; fallback?: string; details?: readonly string[] };

export type TaskReport = Pick<
  Task,
  | 'id'
  | 'number'
  | 'status'
  | 'changedBy'
  | 'analysis'
  | 'question'
  | 'result'
  | 'sources'
  | 'error'
> & {
  selectedExecutor?: TaskExecutor;
  webSearch?: boolean;
  statusAnswer?: string;
  capabilityAnswer?: string;
  windowStatus?: string; // 앱 창을 준비한 결과만 전달하고 실제 창 제목과 프로세스 정보는 제외
  screenProgress?: { model: string; inputs: number };
  sourceTaskNumber?: number;
  liveResult?: LiveResult;
};
