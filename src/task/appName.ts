// 별칭 해석은 Task Manager가 맡고, 로컬에선 완전한 이름만 대조
export function normalizeAppName(name: string) {
  return name.replace(/[™®]/g, '').normalize('NFKC').replace(/\s+/g, '').toLowerCase();
}

export function appNames(spoken: string, product: string) {
  const numbers = (name: string) => normalizeAppName(name).match(/\d+/g)?.join(',');
  // 발화에 있는 판본이 달라졌다면 모델이 제안한 이름은 사용하지 않음.
  if (numbers(spoken) !== numbers(product)) return [spoken];
  return [spoken, product];
}

export function matchesAppName(name: string, names: readonly string[]) {
  const key = normalizeAppName(name);
  return !!key && names.some((candidate) => normalizeAppName(candidate) === key);
}
