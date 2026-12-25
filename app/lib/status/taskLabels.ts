import type { TaskAnalysis, TaskExecutor, TaskReport } from '../../../src/task/types';

export const intentLabels: Record<TaskAnalysis['intent'], string> = {
  new: '새 작업',
  correct: '요청 정정',
  clarify: '정보 보충',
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

export function taskLabel({ status, changedBy, analysis, selectedExecutor }: TaskReport) {
  if (changedBy) {
    const action = changedBy.intent === 'cancel' ? '취소됨' : '대체됨';
    return `${action} · 위임 #${changedBy.number}`;
  }
  if (status === 'cancelled') return '분석 취소';
  if (status === 'failed') return '분석 실패';
  if (status === 'clarifying') return '확인 필요';
  if (analysis?.intent === 'cancel') return '취소 처리';
  if (analysis?.intent === 'status') return '상태 확인';
  if (analysis?.intent === 'capability') return '가능 여부 문의';

  const selection = selectedExecutor ? `${executorLabels[selectedExecutor]} 선택` : '분석 완료';
  if (analysis?.intent === 'correct') return `정정 반영 · ${selection}`;
  if (analysis?.intent === 'clarify') return `보충 반영 · ${selection}`;
  return selection;
}
