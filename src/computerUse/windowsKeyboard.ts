import koffi from 'koffi';
import type { ComputerAction } from 'openai/resources/responses/responses';

// 화면에 표시할 이름과 실제로 누를 Windows 가상 키를 함께 관리.
const shortcuts = new Map<string, [string, ...number[]]>([
  ['ENTER', ['Enter', 0x0d]],
  ['TAB', ['Tab', 0x09]],
  ['BACKSPACE', ['Backspace', 0x08]],
  ['ESCAPE', ['Esc', 0x1b]],
  ['SPACE', ['Space', 0x20]],
  ['PAGEUP', ['Page Up', 0x21]],
  ['PAGEDOWN', ['Page Down', 0x22]],
  ['END', ['End', 0x23]],
  ['HOME', ['Home', 0x24]],
  ['LEFT', ['←', 0x25]],
  ['UP', ['↑', 0x26]],
  ['RIGHT', ['→', 0x27]],
  ['DOWN', ['↓', 0x28]],
  ['CTRL+A', ['Ctrl + A', 0x11, 0x41]],
  ['CTRL+F', ['Ctrl + F', 0x11, 0x46]],
  ['CTRL+L', ['Ctrl + L', 0x11, 0x4c]],
  ['CTRL+N', ['Ctrl + N', 0x11, 0x4e]],
  ['SHIFT+TAB', ['Shift + Tab', 0x10, 0x09]],
]);

function shortcut(keys: string[]) {
  if (!Array.isArray(keys) || !keys.length || keys.length > 2) return;
  if (!keys.every((key) => typeof key === 'string' && /^[a-zA-Z][a-zA-Z+ _-]*$/.test(key))) return;
  const name = keys
    .join('+')
    .toUpperCase()
    .replace(/ *\+ */g, '+')
    .replace(/^PAGE[ _-](UP|DOWN)$/, 'PAGE$1')
    .replace(/^CONTROL\+/, 'CTRL+')
    .replace(/^ARROW[ _-]?(LEFT|UP|RIGHT|DOWN)$/, '$1')
    .replace(/^RETURN$/, 'ENTER')
    .replace(/^ESC$/, 'ESCAPE')
    .replace(/^SPACEBAR$/, 'SPACE');
  return shortcuts.get(name);
}

// 줄바꿈이나 탭은 별도 키 동작으로만 허용. 짝이 맞지 않는 UTF-16도 거절.
function validText(text: string) {
  return (
    typeof text === 'string' &&
    text.length > 0 &&
    text.length <= 500 &&
    !/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(text)
  );
}

export function keyboardLabel(action: ComputerAction): string | undefined {
  if (action?.type === 'type' && validText(action.text)) return '텍스트 입력';
  if (action?.type === 'keypress') {
    const keys = shortcut(action.keys);
    if (keys) return `${keys[0]} 누르기`;
  }
}

const extended = 0x01;
const keyUp = 0x02;
const unicode = 0x04;

function event(vk: number, scan: number, flags: number) {
  return { type: 1, key: { vk, scan, flags, time: 0, extra: 0 }, padding: [0, 0] };
}

export function createWindowsKeyboard() {
  const user = koffi.load('user32.dll');
  const state = user.func('int16_t __stdcall GetAsyncKeyState(int)');
  const key = koffi.struct({
    vk: 'uint16_t',
    scan: 'uint16_t',
    flags: 'uint32_t',
    time: 'uint32_t',
    extra: 'uintptr_t',
  });
  // INPUT 공용체의 MOUSEINPUT은 KEYBDINPUT보다 8바이트 큼.
  const input = koffi.struct({ type: 'uint32_t', key, padding: koffi.array('uint32_t', 2) });
  const sendInput = user.func('__stdcall', 'SendInput', 'uint32_t', [
    'uint32_t',
    koffi.pointer(input),
    'int',
  ]);

  function send(action: ComputerAction): boolean {
    const events: ReturnType<typeof event>[] = [];
    if (action?.type === 'type' && validText(action.text)) {
      // 문자열을 UTF-16 단위로 보내 한영 전환과 클립보드에 의존하지 않음.
      for (let i = 0; i < action.text.length; i++) {
        const code = action.text.charCodeAt(i);
        events.push(event(0, code, unicode), event(0, code, unicode | keyUp));
      }
    } else if (action?.type === 'keypress') {
      const combo = shortcut(action.keys);
      if (!combo) return false;
      const [, ...keys] = combo;
      if (keys.some((vk) => state(vk) < 0)) return false;
      for (const vk of keys) events.push(event(vk, 0, vk >= 0x21 && vk <= 0x28 ? extended : 0));
      for (const { key } of [...events].reverse()) events.push(event(key.vk, 0, key.flags | keyUp));
    } else return false;

    if ([1, 2, 4, 5, 6, 16, 17, 18, 27, 91, 92].some((vk) => state(vk) < 0)) return false;
    const sent = sendInput(events.length, events, input.size);
    if (sent === events.length) return true;
    // 부분 전송 시 이미 눌린 키만 역순으로 해제하고 본문은 재전송하지 않음.
    const releases: ReturnType<typeof event>[] = [];
    for (const { key } of events.slice(0, sent)) {
      if (key.flags & keyUp) releases.pop();
      else releases.push(event(key.vk, key.scan, key.flags | keyUp));
    }
    if (releases.length) sendInput(releases.length, releases.reverse(), input.size);
    return false;
  }
  return { send };
}
