import { basename } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { Rectangle } from 'electron';
import koffi from 'koffi';
import { matchesAppName } from '../task/appName.ts';

export type AppProcess = { pid: number; executable: string };
export type CloseResult = 'closed' | 'changed' | 'unavailable' | 'pending' | 'unknown';

export type AppWindow = {
  root: number;
  pid: number;
  contentPid?: number;
  onDisplay: boolean;
  hidden: boolean;
  minimized: boolean;
  foreground: boolean;
};

// 실행 파일의 제품명과 설명을 읽는다. 문서 이름이나 브라우저 탭 제목은 앱 식별에 쓰지 않는다.
function createProductReader() {
  const version = koffi.load('version.dll');
  const size = version.func('uint32_t __stdcall GetFileVersionInfoSizeW(str16, void *)');
  const read = version.func('int __stdcall GetFileVersionInfoW(str16, uint32_t, uint32_t, void *)');
  const query = version.func('int __stdcall VerQueryValueW(void *, str16, _Out_ void **, void *)');

  return function productNames(file: string) {
    const bytes = size(file, null);
    if (!bytes || bytes > 1024 * 1024) return [];
    const data = Buffer.alloc(bytes);
    if (!read(file, 0, bytes, data)) return [];

    // VerQueryValueW의 포인터는 data 내부를 가리킨다. 번역 표는 바이트, 문자열은 UTF-16 길이.
    function field(key: string, unit: number) {
      const ptr = [0n];
      const length = new Uint32Array(1);
      if (!query(data, key, ptr, length) || !ptr[0]) return;
      const start = Number(ptr[0] - koffi.address(data));
      const end = start + length[0] * unit;
      if (start >= 0 && end <= data.length) return data.subarray(start, end);
    }

    const translations = field('\\VarFileInfo\\Translation', 1);
    const names: string[] = [];
    if (!translations) return names;
    for (let i = 0; i + 4 <= translations.length; i += 4) {
      const language = translations.readUInt16LE(i).toString(16).padStart(4, '0');
      const codePage = translations
        .readUInt16LE(i + 2)
        .toString(16)
        .padStart(4, '0');
      const prefix = '\\StringFileInfo\\' + language + codePage + '\\';
      for (const key of ['ProductName', 'FileDescription']) {
        const value = field(prefix + key, 2);
        if (value) names.push(value.toString('utf16le').replace(/\0+$/, ''));
      }
    }
    return names;
  };
}

export function createWindowsApp() {
  const kernel = koffi.load('kernel32.dll');
  const user = koffi.load('user32.dll');
  const dwm = koffi.load('dwmapi.dll');
  const processes = kernel.func('int __stdcall K32EnumProcesses(void *, uint32_t, void *)');
  const open = kernel.func('uintptr_t __stdcall OpenProcess(uint32_t, int, uint32_t)');
  const close = kernel.func('int __stdcall CloseHandle(uintptr_t)');
  const image = kernel.func(
    'int __stdcall QueryFullProcessImageNameW(uintptr_t, uint32_t, void *, void *)',
  );
  const callback = koffi.proto('__stdcall', null, 'int', ['uintptr_t', 'intptr_t']);
  const enumerate = user.func('__stdcall', 'EnumWindows', 'int', [
    koffi.pointer(callback),
    'intptr_t',
  ]);
  const owner = user.func('uint32_t __stdcall GetWindowThreadProcessId(uintptr_t, void *)');
  const className = user.func('int __stdcall GetClassNameW(uintptr_t, void *, int)');
  const child = user.func('uintptr_t __stdcall FindWindowExW(uintptr_t, uintptr_t, str16, void *)');
  const visible = user.func('int __stdcall IsWindowVisible(uintptr_t)');
  const style = user.func('int32_t __stdcall GetWindowLongW(uintptr_t, int)');
  const getWindow = user.func('uintptr_t __stdcall GetWindow(uintptr_t, uint32_t)');
  const rect = user.func('int __stdcall GetWindowRect(uintptr_t, void *)');
  const titleLength = user.func('int __stdcall GetWindowTextLengthW(uintptr_t)');
  const attribute = dwm.func(
    'int32_t __stdcall DwmGetWindowAttribute(uintptr_t, uint32_t, void *, uint32_t)',
  );
  const monitor = user.func('uintptr_t __stdcall MonitorFromWindow(uintptr_t, uint32_t)');
  const display = user.func('uintptr_t __stdcall MonitorFromRect(void *, uint32_t)');
  const minimized = user.func('int __stdcall IsIconic(uintptr_t)');
  const foreground = user.func('uintptr_t __stdcall GetForegroundWindow()');
  const show = user.func('int __stdcall ShowWindowAsync(uintptr_t, int)');
  const activate = user.func('int __stdcall SetForegroundWindow(uintptr_t)');
  const post = user.func('int __stdcall PostMessageW(uintptr_t, uint32_t, uintptr_t, intptr_t)');
  const wait = kernel.func('uint32_t __stdcall WaitForSingleObject(uintptr_t, uint32_t)');
  const productNames = createProductReader();

  // 일부 스토어 앱은 ApplicationFrameHost가 창을 표시한다. 실제 앱의 CoreWindow 소유 프로세스도 대조한다.
  const classBuffer = Buffer.alloc(128);
  function contentPid(root: number) {
    const size = className(root, classBuffer, 64);
    if (classBuffer.toString('utf16le', 0, size * 2) !== 'ApplicationFrameWindow') return;
    const core = child(root, 0, 'Windows.UI.Core.CoreWindow', null);
    const pid = new Uint32Array(1);
    if (core && owner(core, pid)) return pid[0];
  }

  function inspect(root: number, bounds: Rectangle, appRoot?: number): AppWindow | undefined {
    const pid = new Uint32Array(1);
    if (!root || !owner(root, pid) || !pid[0] || pid[0] === process.pid) return;
    const extended = style(root, -20); // GWL_EXSTYLE
    if (extended & (0x80 | 0x08000000)) return; // WS_EX_TOOLWINDOW, WS_EX_NOACTIVATE
    const appWindow = !!(extended & 0x40000); // WS_EX_APPWINDOW
    const ownerRoot = getWindow(root, 4); // GW_OWNER
    // 최초 후보는 독립된 창만, 조작 후에는 같은 앱이 직접 연 대화창도 포함한다.
    if (!appWindow && ownerRoot && ownerRoot !== appRoot) return;
    const hidden = !visible(root);
    // 트레이로 닫힌 앱 중 독립적인 작업 표시줄 창만 복원한다. 숨은 내부 창은 제외한다.
    if (hidden) {
      if (!appWindow || ownerRoot) return;
      const box = new Int32Array(4);
      if (!rect(root, box) || box[2] <= box[0] || box[3] <= box[1]) return;
    }
    if (!titleLength(root)) return;
    const cloaked = new Uint32Array(1);
    if (attribute(root, 14, cloaked, 4) !== 0 || cloaked[0]) return; // DWMWA_CLOAKED

    // 최소화된 창은 최소화 직전의 모니터를 확인한다.
    const { x, y, width, height } = bounds;
    const current = display(new Int32Array([x, y, x + width, y + height]), 0);
    return {
      root,
      pid: pid[0],
      contentPid: contentPid(root),
      hidden,
      onDisplay: !!current && current === monitor(root, 0),
      minimized: !!minimized(root),
      foreground: foreground() === root,
    };
  }

  function find(target: readonly string[] | AppProcess, bounds: Rectangle, includeHidden = false) {
    const windows: AppWindow[] = [];
    if (!('pid' in target) && !target.length) return { windows, running: false };

    // 트레이에만 남아 창이 없는 경우도 구분한다. 실행 파일별 판정은 이번 조회에서만 공유.
    const ids = new Uint32Array(8192);
    const used = new Uint32Array(1);
    if (!processes(ids, ids.byteLength, used) || used[0] >= ids.byteLength)
      throw new Error('실행 중인 앱 목록을 확인하지 못했어요.');
    const matched = new Set<number>();
    const files = new Map<string, boolean>();
    const buffer = Buffer.alloc(65536);
    const length = new Uint32Array(1);
    for (const pid of ids.subarray(0, used[0] / 4)) {
      if (!pid || pid === process.pid) continue;
      if ('pid' in target && pid !== target.pid) continue;
      const handle = open(0x1000, 0, pid); // PROCESS_QUERY_LIMITED_INFORMATION
      if (!handle) continue;
      try {
        length[0] = buffer.length / 2;
        if (!image(handle, 0, buffer, length)) continue;
      } finally {
        close(handle);
      }
      const file = buffer.toString('utf16le', 0, length[0] * 2);
      if (!/^[a-z]:\\/i.test(file)) continue;
      // Codex가 찾은 후보는 해당 PID의 실제 실행 파일명으로만 검증한다.
      if ('pid' in target) {
        if (basename(file).toLowerCase() === target.executable.toLowerCase()) matched.add(pid);
        continue;
      }
      if (!files.has(file)) {
        const executable = basename(file).replace(/\.exe$/i, '');
        // 런처와 업데이트 도구가 본 앱과 같은 제품명을 쓰는 경우가 있다.
        const helper = /(?:launcher|crashhandler|crashreporter|updater|unins\d*|setup)$/i.test(
          executable,
        );
        files.set(
          file,
          matchesAppName(executable, target) ||
            (!helper && productNames(file).some((name) => matchesAppName(name, target))),
        );
      }
      if (files.get(file)) matched.add(pid);
    }
    if (!matched.size) return { windows, running: false };

    const pid = new Uint32Array(1);
    const ok = enumerate((root: number) => {
      if (owner(root, pid) && (matched.has(pid[0]) || matched.has(contentPid(root) ?? 0))) {
        const window = inspect(root, bounds);
        if (window && matched.has(window.contentPid ?? window.pid)) windows.push(window);
      }
      return 1;
    }, 0);
    if (!ok) throw new Error('앱의 창 목록을 확인하지 못했어요.');
    const displayed = windows.filter((window) => !window.hidden);
    return { windows: includeHidden || !displayed.length ? windows : displayed, running: true };
  }

  // 동일한 창에 정상 종료를 한 번 요청하고, 창이 가려져도 프로세스 핸들로 종료를 확인한다.
  async function closeApp(
    target: AppWindow,
    bounds: Rectangle,
    signal: AbortSignal,
  ): Promise<CloseResult> {
    signal.throwIfAborted();
    const handle = open(0x00100000, 0, target.contentPid ?? target.pid); // SYNCHRONIZE
    if (!handle) return 'unavailable';
    try {
      const current = inspect(target.root, bounds);
      if (
        !current?.foreground ||
        !current.onDisplay ||
        current.hidden ||
        current.minimized ||
        current.pid !== target.pid ||
        current.contentPid !== target.contentPid ||
        wait(handle, 0) !== 258 // WAIT_TIMEOUT
      )
        return 'changed';
      if (!post(target.root, 0x0010, 0, 0)) return 'unavailable'; // WM_CLOSE
      for (let attempt = 0; attempt < 50; attempt++) {
        await delay(100, undefined, { signal });
        const state = wait(handle, 0);
        if (state === 0) return 'closed';
        if (state !== 258) return 'unknown';
      }
      return 'pending';
    } finally {
      close(handle);
    }
  }

  return {
    find,
    closeApp,
    inspect,
    foreground: (): number => foreground(),
    restore(root: number, minimized: boolean) {
      show(root, minimized ? 9 : 5); // SW_RESTORE / SW_SHOW
    },
    minimize(root: number) {
      return !!show(root, 6); // SW_MINIMIZE
    },
    activate(root: number) {
      activate(root);
    },
  };
}
