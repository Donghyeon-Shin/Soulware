import type { ResponseOutputItem, ResponseOutputText } from 'openai/resources/responses/responses';
import type { WebSource } from './types';

// 인용 범위가 문장 자체일 때는 글을 그대로 두고 문장 뒤에 링크를 붙인다.
function citationRange(text: string, citation: ResponseOutputText.URLCitation) {
  const { start_index: start, end_index: end, url } = citation;
  const target = '](' + url + ')';
  const link = text.indexOf(target, start);
  if (link < 0 || link > end) return [end, end];
  const left = text.lastIndexOf('[', link);
  const right = link + target.length;
  if (left < start || /[\]\r\n]/.test(text.slice(left, link))) return [end, end];
  // ([출처](URL))에서 인용 괄호만 따로 남기지 않는다.
  if (text[left - 1] === '(' && text[right] === ')') return [left - 1, right + 1];
  return [left, right];
}

export function readWebAnswer(
  output: ResponseOutputItem[],
): { result: string; sources: WebSource[] } | undefined {
  const searches = output
    .filter((item) => item.type === 'web_search_call')
    .filter((item) => item.status === 'completed');
  if (!searches.length) return;

  const sources = new Map<string, { title: string; url: string; offsets: number[] }>();
  function addSource(raw: string, title?: string, offset?: number) {
    if (!/^https?:\/\/[^/\\\s]/i.test(raw) || /[\s\\]/.test(raw)) return;
    const url = URL.parse(raw);
    if (!url || url.username || url.password) return;
    const source = sources.get(url.href) ?? {
      title: title?.trim() || url.hostname,
      url: url.href,
      offsets: [],
    };
    if (offset !== undefined && !source.offsets.includes(offset)) source.offsets.push(offset);
    sources.set(url.href, source);
  }

  // 인용 위치는 각 텍스트 조각 기준이다. 링크를 제거하며 최종 문자열의 위치로 바꾼다.
  let result = '';
  for (const item of output) {
    if (item.type !== 'message' || item.phase === 'commentary') continue;
    if (item.status && item.status !== 'completed') continue;
    for (const part of item.content) {
      if (part.type !== 'output_text') continue;
      const citations = (part.annotations ?? [])
        .filter((entry) => entry.type === 'url_citation')
        .sort((a, b) => a.start_index - b.start_index);
      let cursor = 0;
      for (const citation of citations) {
        const { start_index: start, end_index: end } = citation;
        if (!Number.isInteger(start) || !Number.isInteger(end)) continue;
        if (start < 0 || end < start || end > part.text.length) continue;
        const [before, after] = citationRange(part.text, citation);
        result += part.text.slice(cursor, before);
        cursor = Math.max(cursor, after);
        addSource(citation.url, citation.title, result.length);
      }
      result += part.text.slice(cursor);
    }
  }

  // 직접 인용이 없는 경우에만 검색 도구가 실제로 참고한 페이지를 표시한다.
  if (!result.trim()) return;
  if (!sources.size) {
    for (const { action } of searches) {
      if (action?.type !== 'search') continue;
      for (const source of action.sources ?? []) {
        if (source.type === 'url') addSource(source.url);
      }
    }
  }
  if (sources.size) return { result, sources: [...sources.values()] };
}
