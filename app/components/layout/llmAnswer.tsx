import { useState, type ReactNode } from 'react';
import { ArrowUpRight, ChevronDown, Link2 } from 'lucide-react';
import type { WebSource } from '../../../src/task/types';

export type Answer = { result: string; sources?: readonly WebSource[] };

// 검색 답변은 첫 문단이 요약이다. 긴 단일 문단은 문장이 끝나는 곳까지 미리 보여준다.
function preview(text: string) {
  if (text.length <= 200) return text;
  const paragraph = text.split(/\r?\n\s*\r?\n/, 1)[0];
  if (paragraph.length <= 260) return paragraph;
  const sentence = paragraph.slice(100, 260).search(/[.!?。](?:\s|$)/);
  return paragraph.slice(0, sentence >= 0 ? 101 + sentence : 200);
}

function citedText(text: string, sources: readonly WebSource[]) {
  const markers = sources
    .flatMap((source, i) => source.offsets.map((offset) => ({ offset, source, number: i + 1 })))
    .sort((a, b) => a.offset - b.offset);
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (const { offset, number, source } of markers) {
    if (offset > text.length) break;
    parts.push(text.slice(cursor, offset));
    parts.push(
      <a
        key={`${offset}-${number}`}
        href={source.url}
        target='_blank'
        rel='noopener noreferrer'
        title={source.title}
        aria-label={`출처 ${number} ${source.title}`}
        className='mx-0.5 rounded bg-primary/10 px-1 text-xs font-semibold text-primary hover:bg-primary/25'
      >
        {number}
      </a>,
    );
    cursor = offset;
  }
  parts.push(text.slice(cursor));
  return parts;
}

export default function LlmAnswer({
  result,
  sources = [],
  compact,
}: Answer & { compact?: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const short = compact ? preview(result) : result;
  const text = expanded ? result : short;

  return (
    <div className='space-y-1.5 wrap-anywhere'>
      <p className='whitespace-pre-wrap text-foreground'>
        {citedText(text, sources)}
        {text !== result && !/[.!?。]\s*$/.test(text) && '…'}
      </p>
      {short !== result && (
        <button
          className='gap-1 text-xs font-semibold text-primary'
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? '접기' : '전체 답변 보기'}
          <ChevronDown className={expanded ? 'size-3.5 rotate-180' : 'size-3.5'} />
        </button>
      )}
      {sources.length > 0 && (
        <details open={!compact} className='group text-xs'>
          <summary className='inline-flex cursor-pointer items-center gap-1.5 text-primary'>
            <Link2 className='size-3.5' />
            {sources[0].offsets.length ? '출처' : '참고 페이지'} {sources.length}개
            <ChevronDown className='size-3.5 group-open:rotate-180' />
          </summary>
          <ol className='mt-1 divide-y divide-border'>
            {sources.map(({ title, url }, index) => {
              const { hostname, pathname } = new URL(url);
              const label = title === hostname ? pathname : hostname;
              return (
                <li key={url}>
                  <a
                    href={url}
                    title={url}
                    target='_blank'
                    rel='noopener noreferrer'
                    className='flex items-center gap-2 py-2 text-foreground hover:text-primary'
                  >
                    <span className='font-mono text-primary'>{index + 1}</span>
                    <span className='min-w-0 flex-1'>
                      {title}
                      {label !== '/' && (
                        <span className='mt-0.5 block truncate text-muted-foreground'>{label}</span>
                      )}
                    </span>
                    <ArrowUpRight className='size-3.5 shrink-0' />
                  </a>
                </li>
              );
            })}
          </ol>
        </details>
      )}
    </div>
  );
}
