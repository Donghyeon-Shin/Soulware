import type { TaskContext } from '../../src/task/types';

export type TranscriptLine = {
  speaker: '나' | 'AI';
  text: string;
  sessionStart: number;
  startMs: number;
  endMs: number;
};

export function transcriptReducer(lines: TranscriptLine[], part: TranscriptLine | 'clear') {
  if (part === 'clear') return [];

  const updated = [...lines];
  let insertAt = lines.length;
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (line.sessionStart !== part.sessionStart) break;

    // 두 화자의 전사가 엇갈려 도착해도 말하기 시작한 순서로 표시
    if (line.startMs > part.startMs) {
      insertAt = i;
      continue;
    }
    if (line.speaker !== part.speaker) {
      if (line.endMs <= part.startMs) break;
      continue; // 겹쳐서 말한 경우에만 앞선 같은 화자의 기록을 찾음
    }
    if (part.startMs - line.endMs > 1000) break;

    updated[i] = { ...line, text: line.text + part.text, endMs: Math.max(line.endMs, part.endMs) };
    return updated;
  }

  updated.splice(insertAt, 0, part);
  return updated;
}

const historyLimit = 12;
const maxLineLength = 8192;

function validText(text: unknown) {
  return typeof text === 'string' && text.length <= maxLineLength && text.trim().length > 0;
}

// 자막을 합치기 전에 위임 시각으로 나눠야 바로 이어진 정정이 앞선 요청에 섞이지 않음
export function getTaskContext(
  parts: TranscriptLine[],
  previousOffsetMs: number,
  offsetMs: number,
  lastResult?: { id: string; startMs: number },
): TaskContext {
  const available = parts.filter((part) => part.startMs <= offsetMs);
  // AI가 중간에 짧게 맞장구쳐도 사용자의 한 문장은 이어 붙임
  const lines = available
    .filter((part) => part.speaker === '나' && part.startMs > previousOffsetMs)
    .reduce<TranscriptLine[]>(transcriptReducer, []);
  const latest = lines.at(-1);

  // 화면 자막은 1초 이상 쉬면 나뉘지만, 같은 위임에서 이어 말한 조건은 원문에 남긴다.
  const lastReply = available.reduce(
    (time, part) =>
      part.speaker === 'AI' && latest && part.startMs < latest.startMs
        ? Math.max(time, part.startMs)
        : time,
    -1,
  );
  const utterances = lines.filter(
    (line) =>
      line.sessionStart === latest?.sessionStart &&
      offsetMs - line.endMs <= 10_000 &&
      line.endMs > lastReply,
  );
  const originalRequest = utterances
    .map((line) => line.text.trim())
    .join(' ')
    .trim();
  const requestStart = utterances[0]?.startMs ?? Infinity;

  const history = available
    .filter((part) => part.startMs < requestStart)
    .reduce<TranscriptLine[]>(transcriptReducer, [])
    .filter((line) => validText(line.text));
  const recentConversation = history
    .slice(-historyLimit)
    .map(({ speaker, text }) => ({ speaker, text: text.trim() }));
  // 오래된 결과나 사용자가 말하기 시작한 뒤 도착한 결과는 이번 발화와 연결하지 않는다.
  const beforeHistory = history.at(-historyLimit - 1);
  const inContext =
    lastResult &&
    lastResult.startMs < requestStart &&
    (!beforeHistory || lastResult.startMs > beforeHistory.endMs);
  return {
    originalRequest: validText(originalRequest) ? originalRequest : undefined,
    recentConversation,
    ...(inContext && originalRequest ? { lastResultId: lastResult.id } : {}),
  };
}

// Main에서 IPC로 받은 대화의 화자와 길이 검사
export function isTaskContext(value: unknown): value is TaskContext {
  if (!value || typeof value !== 'object' || !('recentConversation' in value)) return false;
  if ('lastResultId' in value && typeof value.lastResultId !== 'string') return false;
  if (
    'originalRequest' in value &&
    value.originalRequest !== undefined &&
    !validText(value.originalRequest)
  ) {
    return false;
  }
  const lines = value.recentConversation;
  if (!Array.isArray(lines) || lines.length > historyLimit) return false;
  for (const line of lines) {
    if ((line?.speaker !== '나' && line?.speaker !== 'AI') || !validText(line.text)) return false;
  }
  return true;
}
