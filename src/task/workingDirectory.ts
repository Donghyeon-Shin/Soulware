import { stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, normalize } from 'node:path';

// 사용자가 시스템 폴더를 옮겼더라도 Electron이 알려 주는 실제 위치를 사용
export const userFolders = [
  'home',
  'desktop',
  'downloads',
  'documents',
  'pictures',
  'music',
  'videos',
] as const;

// 경로 유효성 검사 및 실제 위치 확인
export async function resolveWorkingDirectory(
  requested: string | null,
  previous: string | undefined,
  getPath: (folder: (typeof userFolders)[number]) => string,
) {
  try {
    let path: string;
    if (requested === null) {
      path = previous ?? getPath('home');
    } else {
      const location = requested.trim().replaceAll('\\', '/');
      const [root, ...parts] = location.split('/');
      const folder = userFolders.find((name) => name === root.toLowerCase());
      if (parts.includes('..') || /[\x00-\x1f*?"<>|]/.test(location)) return;
      if (folder) {
        path = join(getPath(folder), ...parts);
      } else {
        if (!isAbsolute(location) || location.startsWith('//')) return;
        if (process.platform === 'win32' && !/^[a-z]:\//i.test(location)) return;
        path = normalize(location);
      }
    }

    // 실행 직전에 위치를 확인. 잘못된 위치를 홈으로 대체하면 엉뚱한 곳을 수정할 수 있음.
    const info = await stat(path);
    if (info.isDirectory()) return path;
    if (requested !== null && info.isFile()) return dirname(path);
  } catch {
    return undefined;
  }
}
