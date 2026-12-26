// Main 프로세스에서만 보관한다. 라이브를 다시 연결해도 유지하고 앱 종료 시 초기화한다.
let alwaysAllow = false;

export function isAlwaysAllowed() {
  return alwaysAllow;
}

export function setAlwaysAllow(enabled: boolean) {
  alwaysAllow = enabled;
  return alwaysAllow;
}
