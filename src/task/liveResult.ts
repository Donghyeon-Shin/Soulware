import { isWithinTokenLimit } from 'gpt-tokenizer/encoding/o200k_base';
import type { LiveResult, Task } from './types';

export const maxCommentaryTokens = 500;
const shortAnswerLength = 200;
const logOnly = '작업 결과는 이벤트 로그에서 확인할 수 있어요.';
export const privateData =
  /\b[a-z]:[\\/]|\\\\|\.env\b|\bsk-[\w-]{16,}|-----BEGIN .*PRIVATE KEY-----/i;

// GPT-Live 전용 인코딩을 확인할 수 없어 o200k_base로 추정. 특수 토큰 표기도 일반 텍스트로 셈
function fitsCommentary(text: string, limit = maxCommentaryTokens) {
  const options = { disallowedSpecial: new Set<string>() };
  return isWithinTokenLimit(text, limit, options) !== false;
}

function voiceContent(text?: string) {
  if (!text?.trim() || privateData.test(text)) return;
  const labeled = `작업 결과\n${text}`;
  if (fitsCommentary(labeled)) return labeled;
  // 제목 때문에 500토큰을 넘을 때만 제목을 생략
  if (fitsCommentary(text)) return text;
}

export function codexLiveResult(task: Task): LiveResult | undefined {
  if (task.status !== 'completed') return;
  const content = voiceContent(task.result);
  // 원문 전송 여부는 위에서 토큰으로 판정. UTF-8 바이트 수까지 한도 안이면 재시도용 요약도 필요 없음
  const needsBackup = !content || Buffer.byteLength(content) > maxCommentaryTokens;
  const summary =
    voiceContent(task.voiceSummary) ??
    (needsBackup ? voiceContent(task.codexContext?.summary) : undefined);
  if (!content) return { content: summary ?? logOnly };
  return { content, fallback: summary !== content ? summary : undefined };
}

// 무음 참고 자료도 한 번에 500토큰. 제목과 인코딩 차이를 고려해 여유두고 나눠서 전송
function splitForLive(text: string): string[] {
  if (fitsCommentary(text, 420)) return [text];
  const chars = Array.from(text);
  const left = chars.slice(0, Math.floor(chars.length / 2)).join('');
  const space = Math.max(left.lastIndexOf('\n'), left.lastIndexOf(' ')) + 1;
  const cut = space > left.length / 2 ? space : left.length;
  return [...splitForLive(text.slice(0, cut)), ...splitForLive(text.slice(cut))];
}

// 검색 결과는 첫 문단이 요약. 목록의 '1.'은 문장 끝으로 보지 않음
function opening(text: string) {
  const paragraph = text.split(/\r?\n\s*\r?\n/, 1)[0];
  if (paragraph.length <= shortAnswerLength) return paragraph;
  const start = Array.from(paragraph).slice(0, shortAnswerLength).join('');
  const end = start.search(/\r?\n|(?<=\D[.!?。])\s/u);
  if (end > 0) return start.slice(0, end);
  const space = start.lastIndexOf(' ');
  return space > start.length / 2 ? start.slice(0, space) : start;
}

// 실패 사유는 그대로 음성에 전달되므로 화면에서 가져온 설명도 같은 한도를 지킨다.
export function screenFailure(reason: string, answer: string) {
  const detail = answer.replace(/https?:\/\/\S+/gi, '').trim();
  const message = reason + ' ' + detail;
  return detail && !privateData.test(detail) && fitsCommentary('작업 실패\n' + message)
    ? message
    : reason;
}

export function llmLiveResult(task: Task): LiveResult | undefined {
  if (task.status !== 'completed') return;
  // 출처 링크는 이벤트 로그에만 남기고, 민감한 정보는 무음 자료에도 보내지 않음
  const text = task.result?.replace(/https?:\/\/\S+/gi, '').trim();
  if (!text || privateData.test(text)) return { content: logOnly };
  if (text.length <= shortAnswerLength) {
    const content = voiceContent(text);
    if (content) return { content };
  }

  // 번역처럼 요약이 없는 답변은 Live가 도입부와 세부 내용을 함께 보고 요약
  const lead = opening(text);
  const [first, ...rest] = splitForLive(lead);
  const remaining = text.slice(lead.length).trim();
  if (remaining) rest.push(...splitForLive(remaining));
  return {
    content: `긴 답변 #${task.number}\n${first}`,
    details: rest.map((part, i) => `답변 #${task.number} 세부 내용 ${i + 1}\n${part}`),
    fallback: logOnly,
  };
}
