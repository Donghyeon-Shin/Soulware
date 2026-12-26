import koffi from 'koffi';
import type { Point } from 'electron';

export type Pixel = Point & { r: number; g: number; b: number };

// Windows 가상 데스크톱은 왼쪽이나 위쪽 보조 모니터의 원점이 음수일 수 있음.
export function absoluteAxis(value: number, origin: number, length: number) {
  const offset = value - origin;
  if (!Number.isInteger(offset) || offset < 0 || offset >= length || length > 65536) return;
  const first = Math.ceil((offset * 65536) / length);
  const last = Math.ceil(((offset + 1) * 65536) / length) - 1;
  return Math.floor((first + last) / 2);
}

// 실제 클릭 제안이 있을 때만 Windows API를 준비.
export function createWindowsMouse() {
  const user = koffi.load('user32.dll');
  const point = koffi.struct({ x: 'int32_t', y: 'int32_t' });
  const windowAt = user.func('__stdcall', 'WindowFromPhysicalPoint', 'uintptr_t', [point]);
  const ancestor = user.func('uintptr_t __stdcall GetAncestor(uintptr_t, uint32_t)');
  const owner = user.func('uint32_t __stdcall GetWindowThreadProcessId(uintptr_t, void *)');
  const rect = user.func('int __stdcall GetWindowRect(uintptr_t, void *)');
  const dpi = user.func('uint32_t __stdcall GetDpiForWindow(uintptr_t)');
  const title = user.func('int __stdcall GetWindowTextW(uintptr_t, void *, int)');
  const getDC = user.func('uintptr_t __stdcall GetDC(uintptr_t)');
  const releaseDC = user.func('int __stdcall ReleaseDC(uintptr_t, uintptr_t)');
  const pixel = koffi.load('gdi32.dll').func('uint32_t __stdcall GetPixel(uintptr_t, int, int)');
  const keyState = user.func('int16_t __stdcall GetAsyncKeyState(int)');
  const getClip = user.func('int __stdcall GetClipCursor(void *)');
  const metric = user.func('int __stdcall GetSystemMetrics(int)');
  const mouse = koffi.struct({
    dx: 'int32_t',
    dy: 'int32_t',
    data: 'uint32_t',
    flags: 'uint32_t',
    time: 'uint32_t',
    extraInfo: 'uintptr_t',
  });
  const input = koffi.struct({ type: 'uint32_t', mouse });
  const send = user.func('__stdcall', 'SendInput', 'uint32_t', [
    'uint32_t',
    koffi.pointer(input),
    'int',
  ]);

  function targetAt(position: Point) {
    const child = windowAt(position);
    const root = child && ancestor(child, 2); // GA_ROOT
    const pid = new Uint32Array(1);
    const bounds = new Int32Array(4);
    if (!root || !owner(root, pid) || !pid[0] || pid[0] === process.pid || !rect(root, bounds))
      return;
    const scale = dpi(root);
    const name = Buffer.alloc(1024);
    const length = title(root, name, name.length / 2);
    if (!scale || !length) return;
    return {
      title: name.toString('utf16le', 0, length * 2),
      key: [root, child, pid[0], scale, ...bounds].join('/'),
    };
  }

  // 클릭 중심은 항상 확인하고 주변 점은 글자 테두리나 애니메이션에 따른 작은 차이를 허용.
  function checkPixels(point: Point, samples: Pixel[]) {
    const dc = getDC(0);
    if (!dc) return 'unreadable';
    try {
      let differences = 0;
      for (const { x, y, r, g, b } of samples) {
        const color = pixel(dc, x, y);
        if (color === 0xffffffff) return 'unreadable';
        if (
          Math.abs((color & 255) - r) <= 24 &&
          Math.abs(((color >> 8) & 255) - g) <= 24 &&
          Math.abs(((color >> 16) & 255) - b) <= 24
        )
          continue;
        if (x === point.x && y === point.y) return 'changed';
        differences++;
      }
      if (differences > Math.floor((samples.length - 1) / 4)) return 'changed';
    } finally {
      releaseDC(0, dc);
    }
  }

  function click(position: Point) {
    // 마우스 버튼, 보조 키, Esc, Windows 키가 눌렸으면 입력하지 않음.
    const held = [1, 2, 4, 5, 6, 16, 17, 18, 27, 91, 92].some((key) => keyState(key) < 0);
    if (held || metric(23)) return false; // SM_SWAPBUTTON
    const clip = new Int32Array(4);
    if (
      !getClip(clip) ||
      position.x < clip[0] ||
      position.x >= clip[2] ||
      position.y < clip[1] ||
      position.y >= clip[3]
    )
      return false;
    const dx = absoluteAxis(position.x, metric(76), metric(78));
    const dy = absoluteAxis(position.y, metric(77), metric(79));
    if (dx === undefined || dy === undefined) return false;
    // MOVE | ABSOLUTE | VIRTUALDESK, LEFTDOWN, LEFTUP 순서로 한 번에 전송.
    const events = [0x0001 | 0x8000 | 0x4000, 0x0002, 0x0004].map((flags) => ({
      type: 0,
      mouse: { dx, dy, flags, data: 0, time: 0, extraInfo: 0 },
    }));
    const count = send(events.length, events, input.size);
    if (count === 2) send(1, [events[2]], input.size); // 눌림만 전달됐다면 해제.
    return count === events.length;
  }

  return { targetAt, checkPixels, click };
}
