import koffi from 'koffi';
import type { Point, Rectangle } from 'electron';

export type WindowTarget = {
  root: number;
  pid: number;
  child: number;
  key: string;
  title: string;
  bounds: Rectangle;
};

export function createWindowsTarget() {
  const user = koffi.load('user32.dll');
  const point = koffi.struct({ x: 'int32_t', y: 'int32_t' });
  const windowAt = user.func('__stdcall', 'WindowFromPhysicalPoint', 'uintptr_t', [point]);
  const ancestor = user.func('uintptr_t __stdcall GetAncestor(uintptr_t, uint32_t)');
  const owner = user.func('uint32_t __stdcall GetWindowThreadProcessId(uintptr_t, void *)');
  const rect = user.func('int __stdcall GetWindowRect(uintptr_t, void *)');
  const dpi = user.func('uint32_t __stdcall GetDpiForWindow(uintptr_t)');
  const title = user.func('int __stdcall GetWindowTextW(uintptr_t, void *, int)');
  const minimized = user.func('int __stdcall IsIconic(uintptr_t)');
  const activate = user.func('int __stdcall SetForegroundWindow(uintptr_t)');
  const foreground = user.func('uintptr_t __stdcall GetForegroundWindow()');
  const gui = koffi.struct({
    size: 'uint32_t',
    flags: 'uint32_t',
    active: 'uintptr_t',
    focus: 'uintptr_t',
    capture: 'uintptr_t',
    menu: 'uintptr_t',
    move: 'uintptr_t',
    caret: 'uintptr_t',
    caretRect: koffi.array('int32_t', 4),
  });
  const threadInfo = user.func('__stdcall', 'GetGUIThreadInfo', 'int', [
    'uint32_t',
    koffi.inout(koffi.pointer(gui)),
  ]);

  function describe(child: number, display?: Rectangle): WindowTarget | undefined {
    const root = child && ancestor(child, 2); // GA_ROOT
    const pid = new Uint32Array(1);
    const bounds = new Int32Array(4);
    if (
      !root ||
      !owner(root, pid) ||
      !pid[0] ||
      pid[0] === process.pid ||
      minimized(root) ||
      !rect(root, bounds)
    )
      return;
    if (
      display &&
      (bounds[2] <= display.x ||
        bounds[3] <= display.y ||
        bounds[0] >= display.x + display.width ||
        bounds[1] >= display.y + display.height)
    )
      return;
    const scale = dpi(root);
    const name = Buffer.alloc(1024);
    const length = title(root, name, name.length / 2);
    if (!scale || !length) return;
    return {
      root,
      pid: pid[0],
      child,
      title: name.toString('utf16le', 0, length * 2),
      bounds: {
        x: bounds[0],
        y: bounds[1],
        width: bounds[2] - bounds[0],
        height: bounds[3] - bounds[1],
      },
      key: [root, pid[0], scale, ...bounds].join('/'),
    };
  }

  function at(position: Point) {
    return describe(windowAt(position));
  }

  // Electron이 나열한 창에서만 선택. Renderer에서 HWND를 받지 않는다.
  function fromSource(id: string, display: Rectangle) {
    const match = /^window:(\d+):0$/.exec(id);
    if (!match) return;
    const handle = Number(match[1]);
    if (!Number.isSafeInteger(handle)) return;
    const target = describe(handle, display);
    if (target?.root === handle) return target;
  }

  function sameWindow(target: WindowTarget) {
    const current = describe(target.root);
    return current?.key === target.key && current.title === target.title;
  }

  // key에 위치가 포함되므로 드래그 후에는 창 핸들과 소유 프로세스로 다시 확인한다.
  function measureMove(target: WindowTarget) {
    const current = describe(target.root);
    if (current?.root !== target.root || current.pid !== target.pid) return;
    const before = target.bounds;
    const after = current.bounds;
    if (before.width !== after.width || before.height !== after.height) return 'resized';
    return { dx: after.x - before.x, dy: after.y - before.y };
  }

  function focus(target: WindowTarget) {
    return sameWindow(target) && !!activate(target.root);
  }

  // 클릭한 자식 창과 입력 컨트롤은 다를 수 있다. 두 창의 최상위 창은 같아야 한다.
  function hasFocus(target: WindowTarget) {
    const state = { size: gui.size, active: 0, focus: 0, flags: 0 };
    return (
      sameWindow(target) &&
      threadInfo(0, state) &&
      !(state.flags & 0x1e) &&
      state.active === target.root &&
      !!state.focus &&
      ancestor(state.focus, 2) === target.root &&
      foreground() === target.root
    );
  }

  function isForeground(target: WindowTarget) {
    return foreground() === target.root;
  }

  return { at, fromSource, focus, hasFocus, isForeground, measureMove };
}
