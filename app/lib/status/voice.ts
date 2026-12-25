export type VoiceMode = '데모' | '라이브';
export type LiveStatus = 'connecting' | 'connected' | 'closing';
export type VoicePhase = 'idle' | 'demo' | 'pending' | LiveStatus;

const liveLabels = {
  idle: { state: '마이크 대기 중', action: '라이브 시작' },
  pending: { state: '마이크 연결 중', action: '취소' },
  connecting: { state: 'GPT-Live 연결 중', action: '연결 취소' },
  connected: { state: 'GPT-Live 연결됨', action: '라이브 종료' },
  closing: { state: '라이브 종료 중', action: '종료 확인 중' },
};

export function voiceLabels(mode: VoiceMode, phase: VoicePhase, error: string) {
  if (mode === '데모' || phase === 'demo') {
    return {
      state: phase === 'demo' ? '듣고 있어요' : '대화 대기 중',
      action: phase === 'demo' ? '대화 종료' : '데모 시작',
      detail: '화면 미리보기 · 마이크와 API를 사용하지 않아요.',
    };
  }

  const detail =
    phase === 'pending'
      ? '마이크 권한을 확인하고 있어요.'
      : '시작하면 음성이 OpenAI로 전송되며 API 요금이 발생해요.';
  return { ...liveLabels[phase], detail: error || detail };
}

export function voiceEvent(
  phase: VoicePhase,
  previous: VoicePhase,
  duration: string,
  error: string,
) {
  if (phase === 'demo') return '데모 시작';
  if (phase === 'connecting') return '마이크 연결 완료 · GPT-Live 연결 중';
  if (phase !== 'idle') return liveLabels[phase].state;

  // 대기로 돌아온 이유는 직전 단계에 따라 달라진다.
  if (previous === 'demo') return `데모 종료 · ${duration}`;
  if (previous === 'closing' || previous === 'connected') {
    const reason = error ? `오류 · ${error}` : '라이브 종료';
    return `${reason} · ${duration}`;
  }
  if (error) return `오류 · ${error}`;
  if (previous === 'pending') return '마이크 연결 취소';
  if (previous === 'connecting') return 'GPT-Live 연결 취소';
}
