// 앱 이름 필드로 경로, 명령, 실행 인자를 받지 않는다.
export function isAppName(name: unknown): name is string {
  return (
    typeof name === 'string' &&
    /^[\p{L}\p{N}][\p{L}\p{N}\p{M} .+#()_-]{0,79}$/u.test(name) &&
    !/ -|\.(exe|cmd|bat|com|ps1|lnk|url|msi)\b/i.test(name)
  );
}

// 별칭 해석은 Task Manager가 맡고, 로컬에선 완전한 이름만 대조
export function normalizeAppName(name: string) {
  return name.replace(/[™®]/g, '').normalize('NFKC').replace(/\s+/g, '').toLowerCase();
}

// 띄어쓰기와 한국어 조사는 허용하되, 다른 단어 중간이나 더 긴 판본 번호와 일치시키지 않는다.
export function mentionsApp(request: string, name: string) {
  const key = normalizeAppName(name);
  if (!key) return false;
  const pattern = Array.from(key, (char) => char.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&')).join(
    '\\s*',
  );
  return new RegExp('(?<![\\p{L}\\p{N}])' + pattern + '(?![\\p{Script=Latin}\\p{N}])', 'iu').test(
    request.normalize('NFKC').replace(/[™®]/g, ''),
  );
}

const editionWords = [
  ['제로', 'zero'],
  ['원', 'one'],
  ['투', 'two'],
  ['쓰리', '스리', 'three'],
  ['포', 'four'],
  ['파이브', 'five'],
  ['식스', 'six'],
  ['세븐', 'seven'],
  ['에이트', 'eight'],
  ['나인', 'nine'],
  ['텐', 'ten'],
];

// 앱 이름 끝에 띄어 쓴 ‘투’, ‘two’ 등은 판본을 비교할 때만 숫자로 본다.
export function editionNumbers(name: string) {
  const numbers: string[] = name.normalize('NFKC').match(/\d+/g) ?? [];
  const suffix = name.trim().match(/\s+(\S+)$/)?.[1];
  if (suffix) {
    const word = normalizeAppName(suffix);
    const number = editionWords.findIndex((words) => words.includes(word));
    if (number >= 0) numbers.push(String(number));
  }
  return numbers.join(',');
}

export function appNames(spoken: string, product: string) {
  // 발화에 있는 판본이 달라졌다면 모델이 제안한 이름은 사용하지 않음.
  if (editionNumbers(spoken) !== editionNumbers(product)) return [spoken];
  return [spoken, product];
}

export function matchesAppName(name: string, names: readonly string[]) {
  const key = normalizeAppName(name);
  return !!key && names.some((candidate) => normalizeAppName(candidate) === key);
}
