import koffi from 'koffi';
import timers from 'node:timers/promises';
import type { Point } from 'electron';

export type PointerAction =
  | { type: 'click' | 'double_click' | 'drag'; path: Point[] }
  | { type: 'scroll'; path: Point[]; scrollX: number; scrollY: number };

const move = 0x0001 | 0x8000 | 0x4000; // MOVE | ABSOLUTE | VIRTUALDESK
const leftDown = 0x0002;
const leftUp = 0x0004;
const wheel = 0x0800;
const horizontalWheel = 0x1000;

function mouseEvent(flags: number, dx = 0, dy = 0, data = 0) {
  return { type: 0, mouse: { dx, dy, flags, data: data >>> 0, time: 0, extraInfo: 0 } };
}

// Windows 휠 한 칸은 120 단위. 실제 스크롤 거리는 앱과 사용자 설정마다 다르다.
function wheelDelta(pixels: number) {
  return Math.sign(pixels) * Math.max(1, Math.round(Math.abs(pixels) / 100)) * 120;
}

// Windows 가상 데스크톱은 왼쪽이나 위쪽 보조 모니터의 원점이 음수일 수 있음.
export function absoluteAxis(value: number, origin: number, length: number) {
  const offset = value - origin;
  if (!Number.isInteger(offset) || offset < 0 || offset >= length || length > 65536) return;
  const first = Math.ceil((offset * 65536) / length);
  const last = Math.ceil(((offset + 1) * 65536) / length) - 1;
  return Math.floor((first + last) / 2);
}

// 실제 마우스 제안이 있을 때만 Windows API를 준비.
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

  function otherKeyHeld() {
    // 드래그 중에는 앱이 누른 왼쪽 버튼을 제외하고 Esc, 보조 키 등을 확인한다.
    return [2, 4, 5, 6, 16, 17, 18, 27, 91, 92].some((key) => keyState(key) < 0);
  }

  function releaseLeft() {
    // 해제 입력이 전달되지 않은 경우에만 한 번 더 시도한다.
    const up = [mouseEvent(leftUp)];
    for (let attempt = 0; attempt < 2; attempt++) {
      if (send(1, up, input.size) === 1) return true;
    }
    return false;
  }

  async function run(
    action: PointerAction,
    signal: AbortSignal,
    stillActive: () => boolean,
    onDrag?: (point: Point) => void,
  ) {
    if (signal.aborted || keyState(1) < 0 || otherKeyHeld() || metric(23)) return false;
    const clip = new Int32Array(4);
    if (!getClip(clip)) return false;
    const [left, top, width, height] = [76, 77, 78, 79].map((id) => metric(id));
    const moves = [];
    for (const { x, y } of action.path) {
      if (x < clip[0] || x >= clip[2] || y < clip[1] || y >= clip[3]) return false;
      const dx = absoluteAxis(x, left, width);
      const dy = absoluteAxis(y, top, height);
      if (dx === undefined || dy === undefined) return false;
      moves.push(mouseEvent(move, dx, dy));
    }
    if (!moves.length) return false;

    const events = [moves[0]];
    if (action.type === 'scroll') {
      // Windows 세로 휠은 양수가 위쪽이다. 가로와 세로는 별도 이벤트로 보낸다.
      if (action.scrollY) events.push(mouseEvent(wheel, 0, 0, -wheelDelta(action.scrollY)));
      if (action.scrollX)
        events.push(mouseEvent(horizontalWheel, 0, 0, wheelDelta(action.scrollX)));
    } else if (action.type === 'drag') {
      if (moves.length < 2 || send(2, [moves[0], mouseEvent(leftDown)], input.size) !== 2)
        return false;
      let released = false;
      try {
        for (let i = 1; i < moves.length; i++) {
          await timers.setTimeout(16, undefined, { signal });
          if (otherKeyHeld() || !stillActive() || send(1, [moves[i]], input.size) !== 1)
            return false;
          onDrag?.(action.path[i]);
        }
      } finally {
        // 중단, 포커스 상실, 일부 전송 실패 시에도 버튼을 놓는다.
        released = releaseLeft();
      }
      return released;
    } else {
      events.push(mouseEvent(leftDown), mouseEvent(leftUp));
      if (action.type === 'double_click') events.push(mouseEvent(leftDown), mouseEvent(leftUp));
    }
    const count = send(events.length, events, input.size);
    if (events[count - 1]?.mouse.flags === leftDown) releaseLeft();
    return count === events.length;
  }

  return { run };
}
