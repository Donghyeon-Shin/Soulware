import type { TaskAnalysis, TaskExecutor, TaskReport, TaskStatus } from '../../../src/task/types';

// Task 상태
export const taskStatusLabels: Record<TaskStatus, string> = {
  pending: '접수됨',
  analyzing: '요청 분석 중',
  analyzed: '분석 완료 · 실행 전',
  queued: '실행 대기 중',
  clarifying: '추가 확인 대기 중',
  awaitingApproval: '승인 대기 중',
  running: '실행 중',
  completed: '완료',
  failed: '실패',
  cancelled: '취소됨',
};

export const intentLabels: Record<TaskAnalysis['intent'], string> = {
  new: '새 작업',
  correct: '요청 정정',
  clarify: '정보 보충',
  retry: '재시도',
  followUp: '후속 작업',
  cancel: '취소 요청',
  status: '진행 확인',
  capability: '가능 여부 확인',
  unknown: '추가 확인 필요',
};

export const executorLabels: Record<TaskExecutor, string> = {
  codex: 'Codex',
  computerUse: 'Computer Use',
  llm: 'LLM',
};

const activeStatuses: TaskStatus[] = [
  'running',
  'analyzing',
  'awaitingApproval',
  'queued',
  'clarifying',
];

// 진행 중인 작업이 하나면 도구 이름을, 여러 개면 상태별 개수를 표시한다.
export function taskActivity(tasks: readonly { status: TaskStatus; executor?: TaskExecutor }[]) {
  const active = tasks.filter(
    ({ status }) => status === 'pending' || activeStatuses.includes(status),
  );
  if (!active.length) return '진행 중인 작업 없음';
  const states = active.map(({ status }) => (status === 'pending' ? 'analyzing' : status));
  if (active.length === 1) {
    const { executor } = active[0];
    const label = taskStatusLabels[states[0]];
    return executor ? `${executorLabels[executor]} ${label}` : label;
  }
  return activeStatuses
    .flatMap((status) => {
      const count = states.filter((state) => state === status).length;
      return count ? [`${taskStatusLabels[status]} ${count}건`] : [];
    })
    .join(' · ');
}

export function taskLabel({
  status,
  changedBy,
  analysis,
  selectedExecutor,
  webSearch,
  sourceTaskNumber,
  statusAnswer,
  screenProgress,
  capabilityAnswer,
  result,
  error,
}: TaskReport) {
  if (changedBy) {
    const action = changedBy.intent === 'cancel' ? '취소됨' : '대체됨';
    return `${action} · 위임 #${changedBy.number}`;
  }
  if (selectedExecutor && status !== 'analyzed') {
    const name = webSearch ? 'LLM 웹 검색' : executorLabels[selectedExecutor];
    const label = sourceTaskNumber
      ? selectedExecutor === 'computerUse'
        ? `위임 #${sourceTaskNumber} 재시도 · ${name}`
        : `후속 작업 · 위임 #${sourceTaskNumber} 참조 · ${name}`
      : name;
    if (selectedExecutor === 'computerUse') {
      if (status === 'running' && screenProgress?.inputs)
        return `${label} · ${screenProgress.inputs}단계 입력 후 화면 확인 중`;
      if (status === 'running') return `${label} 화면 작업 중`;
      if (status === 'awaitingApproval') return `${label} 동작 승인 대기 중`;
    }
    if (status === 'queued') return `${label} 실행 대기 중`;
    if (status === 'running') return `${label} 실행 중`;
    if (status === 'awaitingApproval') return `${label} 승인 대기 중`;
    if (status === 'clarifying') return `${label} 추가 확인 필요`;
    // LLM과 화면 작업 결과는 제목 아래에 따로 표시
    if (
      status === 'completed' &&
      (selectedExecutor === 'llm' || selectedExecutor === 'computerUse')
    )
      return `${label} 완료`;
    if (status === 'completed') return `${label} 완료 · ${result}`;
    if (status === 'cancelled') return `${label} 작업 취소`;
    if (status === 'failed') return `${label} 실행 실패 · ${error}`;
  }
  if (status === 'cancelled') return '분석 취소';
  if (status === 'failed') return `Task Manager 분석 실패 · 실행 전${error ? ' · ' + error : ''}`;
  if (status === 'clarifying') return '확인 필요';
  if (analysis?.intent === 'cancel') return '취소 처리';
  if (statusAnswer) return `상태 확인 · ${statusAnswer}`;
  if (analysis?.intent === 'status') return '상태 확인';
  if (capabilityAnswer || analysis?.intent === 'capability') return '가능 여부 답변 · 실행 안 함';

  const selection = selectedExecutor ? `${executorLabels[selectedExecutor]} 선택` : '분석 완료';
  if (analysis?.intent === 'followUp') {
    return `후속 작업 · 위임 #${analysis.targetTaskNumber} 참조 · ${selection} · 실행 전`;
  }
  if (analysis?.intent === 'correct') return `정정 반영 · ${selection}`;
  if (analysis?.intent === 'clarify') return `보충 반영 · ${selection}`;
  return selection;
}
