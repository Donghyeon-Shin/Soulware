import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readWebAnswer } from '../src/task/webSearch.ts';

const url = 'https://example.org/news';
const search = {
  type: 'web_search_call',
  status: 'completed',
  action: { type: 'search', sources: [{ type: 'url', url: 'https://examined.example/' }] },
};
const message = (...content) => ({ type: 'message', status: 'completed', content });
const part = (text, annotations = []) => ({ type: 'output_text', text, annotations });
const cite = (start, end, link = url, title = '소식') => ({
  type: 'url_citation',
  start_index: start,
  end_index: end,
  url: link,
  title,
});

test('여러 문단의 한글 인용 마크다운을 제거하고 같은 출처의 각 위치를 보존한다', () => {
  const first = '🔍 조사 결과야. ';
  const link = '([소식](' + url + '))';
  const next = '\n\n두 번째 근거야.';
  const answer = readWebAnswer([
    search,
    { ...message(part('조사 중')), phase: 'commentary' },
    message(
      part(first + link, [cite(first.length, first.length + link.length)]),
      part(next + link, [cite(next.length + 1, next.length + link.length - 1)]),
    ),
  ]);
  const result = first + next;
  assert.deepEqual(answer, {
    result,
    sources: [{ title: '소식', url, offsets: [first.length, result.length] }],
  });
});

test('인용이 가리키는 문장과 앞뒤 텍스트를 보존하고 본문 순서로 출처를 정리한다', () => {
  const link = '[소식](' + url + ')';
  const citation = cite(2, 2 + link.length);
  const answer = readWebAnswer([
    search,
    message(
      part('내용' + link + '과 설명.', [
        cite(link.length + 4, link.length + 6, 'http://news.example', ' '),
        citation,
        citation,
      ]),
    ),
  ]);
  assert.deepEqual(answer, {
    result: '내용과 설명.',
    sources: [
      { title: '소식', url, offsets: [2] },
      { title: 'news.example', url: 'http://news.example/', offsets: [6] },
    ],
  });
});

test('직접 인용이 없으면 검색에 사용한 주소만 링크하고 잘못된 주소·사용자 정보는 제외한다', () => {
  const invalid = [
    'javascript:alert(1)',
    'data:text/html,test',
    'file:///x',
    'https://name:pw@fake.example/',
    'https://',
  ];
  const sources = [...invalid, url, url].map((url) => ({ type: 'url', url }));
  const result = '링크를 제시했어. https://not-a-source.example/';
  assert.deepEqual(
    readWebAnswer([
      { ...search, action: { type: 'search', sources } },
      message(
        part(
          result,
          invalid.map((link) => cite(0, 1, link)),
        ),
      ),
    ]),
    {
      result,
      sources: [{ title: 'example.org', url, offsets: [] }],
    },
  );
});

test('완료한 검색, 답변, 검증할 수 있는 출처가 모두 있어야 한다', () => {
  const reply = message(part('본문', [cite(0, 2)]));
  assert.equal(readWebAnswer([reply]), undefined);
  assert.equal(readWebAnswer([{ ...search, status: 'failed' }, reply]), undefined);
  assert.equal(readWebAnswer([search, { ...reply, status: 'incomplete' }]), undefined);
  assert.equal(readWebAnswer([search, message(part('   '))]), undefined);
  assert.equal(
    readWebAnswer([{ ...search, action: { type: 'search' } }, message(part('본문'))]),
    undefined,
  );
});
