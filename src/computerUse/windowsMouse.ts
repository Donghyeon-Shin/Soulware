import koffi from 'koffi';
import type { Point } from 'electron';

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

  return { click };
}
