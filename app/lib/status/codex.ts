// Codex 로그인 상태
export const codexLoginLabels = {
  chatgpt: 'App Server 연결 성공 · ChatGPT 로그인 확인',
  signedOut: 'ChatGPT 로그인이 필요해요. 터미널에서 codex login을 실행해 주세요.',
  otherAuth: 'ChatGPT가 아닌 다른 인증 방식이 설정되어 있어요.',
  missing: '실행 파일을 찾지 못했어요. Codex 앱이나 CLI 설치 상태를 확인해 주세요.',
  timeout: 'App Server 응답 시간이 초과됐어요.',
  failed: 'App Server 연결 또는 로그인 확인에 실패했어요.',
};

export type CodexLoginStatus = keyof typeof codexLoginLabels;

export type CodexApproval = {
  taskNumber?: number;
  kind: 'command' | 'files' | 'network' | 'permissions';
  details: string;
  cwd?: string;
  reason?: string;
  cancelOnDecline?: boolean;
  preview?: boolean;
};

export type ApprovalDecision = 'accept' | 'decline' | 'cancel';

export const approvalTitles = {
  command: '이 명령을 실행할까요?',
  files: '파일 변경을 허용할까요?',
  network: '이 주소에 연결할까요?',
  permissions: '이번 작업에 권한을 허용할까요?',
};
