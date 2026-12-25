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

    // 두 화자의 전사가 엇갈려 도착해도 말하기 시작한 순서로 표시한다.
    if (line.startMs > part.startMs) {
      insertAt = i;
      continue;
    }
    if (line.speaker !== part.speaker) {
      if (line.endMs <= part.startMs) break;
      continue; // 겹쳐서 말한 경우에만 앞선 같은 화자의 기록을 찾는다.
    }
    if (part.startMs - line.endMs > 1000) break;

    updated[i] = { ...line, text: line.text + part.text, endMs: Math.max(line.endMs, part.endMs) };
    return updated;
  }

  updated.splice(insertAt, 0, part);
  return updated;
}
