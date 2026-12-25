import type { TranscriptLine } from '../transcript';

// 한글 중성 순서에 맞춰 가장 가까운 VRM 입 모양을 선택 하도록 설정
// prettier-ignore
const vowels = [
  'aa', 'ee', 'aa', 'ee',       // ㅏ ㅐ ㅑ ㅒ
  'aa', 'ee', 'aa', 'ee',       // ㅓ ㅔ ㅕ ㅖ
  'oh', 'aa', 'ee', 'ee', 'oh', // ㅗ ㅘ ㅙ ㅚ ㅛ
  'ou', 'aa', 'ee', 'ih', 'ou', // ㅜ ㅝ ㅞ ㅟ ㅠ
  'ih', 'ih', 'ih',             // ㅡ ㅢ ㅣ
] as const;

export type Mouth = {
  vowel: (typeof vowels)[number]; // Text 기반으로 입 모양 선택
  volume: number; // AI 소리 기반으로 소리 크기 계산
};

export function createVowelQueue() {
  // 입 모양 순서 Queue
  const queue: { start: number; end: number; vowel: Mouth['vowel'] }[] = [];

  function add({ text, sessionStart, startMs, endMs }: TranscriptLine) {
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return;
    const shapes: Mouth['vowel'][] = [];
    for (const char of text.normalize('NFC')) {
      if (char < '가' || char > '힣') continue;
      // 받침 28개마다 중성이 바뀐다.
      const index = Math.floor((char.charCodeAt(0) - 0xac00) / 28) % 21;
      shapes.push(vowels[index]);
    }
    if (!shapes.length) return;

    // 자막 조각의 시간 구간을 음절별로 나눠 발음 시점을 추정
    const step = endMs > startMs ? (endMs - startMs) / shapes.length : 110;
    let start = sessionStart + startMs;
    for (const vowel of shapes) {
      queue.push({ start, end: start + step, vowel });
      start += step;
    }
    queue.sort((a, b) => a.start - b.start);
  }

  function current(now: number) {
    // 늦은 자막을 따라잡으려고 이전 음절을 다시 재생하지 않도록 설정
    while (queue.length && (queue[0].end + 120 < now || queue[1]?.start <= now)) queue.shift();
    return queue.length && queue[0].start <= now ? queue[0].vowel : 'aa';
  }

  return { add, current };
}
