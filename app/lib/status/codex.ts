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
