import assert from 'node:assert/strict';
import { test } from 'node:test';
import koffi from 'koffi';
import { createWindowsKeyboard, keyboardLabel } from '../src/computerUse/windowsKeyboard.ts';

const type = (text) => ({ type: 'type', text });
const press = (...keys) => ({ type: 'keypress', keys });

// Koffi 구조체 크기는 실제로 계산하고 DLL과 키 입력은 모의 구현으로 대체한다.
function setup(t) {
  const state = t.mock.fn(() => 0);
  const send = t.mock.fn((count) => count);
  t.mock.method(koffi, 'load', () => ({
    func: (signature, name) => {
      if (signature.includes('GetAsyncKeyState')) return state;
      assert.equal(name, 'SendInput');
      return send;
    },
  }));
  const keyboard = createWindowsKeyboard();
  const events = (index = 0) => {
    const [count, inputs, size] = send.mock.calls[index].arguments;
    assert.equal(size, koffi.sizeof('uintptr_t') === 8 ? 40 : 28);
    assert.equal(count, inputs.length);
    return inputs.map(({ type, key }) => {
      assert.equal(type, 1);
      return [key.vk, key.scan, key.flags];
    });
  };
  return { keyboard, send, state, events };
}

test('한글과 이모지를 UTF-16 순서대로 한 번만 입력하고 Enter를 덧붙이지 않는다', (t) => {
  const { keyboard, send, events } = setup(t);
  assert.equal(keyboardLabel(type('한😀')), '텍스트 입력');
  assert.ok(keyboard.send(type('한😀')));
  assert.equal(send.mock.callCount(), 1);
  assert.deepEqual(
    events(),
    [0xd55c, 0xd83d, 0xde00].flatMap((code) => [
      [0, code, 4],
      [0, code, 6],
    ]),
  );
  assert.ok(keyboard.send(type('가'.repeat(500))));
});

test('허용된 조합만 누르고 역순으로 해제한다', (t) => {
  const { keyboard, events } = setup(t);
  assert.equal(keyboardLabel(press('Control', 'f')), 'Ctrl + F 누르기');
  assert.ok(keyboard.send(press('CTRL', 'F')));
  assert.deepEqual(events(), [
    [17, 0, 0],
    [70, 0, 0],
    [70, 0, 2],
    [17, 0, 2],
  ]);
  assert.ok(keyboard.send(press('ArrowLeft')));
  assert.deepEqual(events(1), [
    [37, 0, 1],
    [37, 0, 3],
  ]);
  for (const key of [
    'Return',
    'ESC',
    'Page_Down',
    'left',
    'Home',
    'Shift+Tab',
    'CTRL+A',
    'CTRL+L',
    'CTRL+N',
  ]) {
    assert.ok(keyboardLabel(press(key)));
  }
});

test('지원하지 않는 키 조합과 여러 줄, 제어 문자, 손상된 문자열은 실행하지 않는다', (t) => {
  const { keyboard, send } = setup(t);
  for (const action of [
    press('Ctrl', 'V'),
    press('Win', 'R'),
    press('Alt', 'F4'),
    press('Shift', 'Enter'),
    press('Ctrl', 'A', 'Enter'),
    press('Tab', 'Enter'),
    press('Ctrl'),
    press(''),
    press(),
    type(''),
    type('한'.repeat(501)),
    type('a\nb'),
    type('a\rb'),
    type('a\tb'),
    type('\x00'),
    type('\u2028'),
    type('\u2029'),
    type('\ud800'),
    type('\udfff'),
    { type: 'click' },
  ]) {
    assert.equal(keyboardLabel(action), undefined);
    assert.equal(keyboard.send(action), false);
  }
  assert.equal(send.mock.callCount(), 0);
});

test('사용자가 누르고 있는 보조 키와 마우스 버튼, Esc는 그대로 둔다', (t) => {
  const { keyboard, send, state } = setup(t);
  for (const held of [1, 16, 17, 18, 27, 91]) {
    state.mock.mockImplementation((vk) => (vk === held ? -32768 : 0));
    assert.equal(keyboard.send(type('테스트')), false);
  }
  assert.equal(send.mock.callCount(), 0);
});

test('부분 전송 시 남아 있는 키만 해제하고 입력을 반복하지 않는다', (t) => {
  const { keyboard, send, events } = setup(t);
  for (const [count, expected] of [
    [0, []],
    [1, [17]],
    [2, [65, 17]],
    [3, [17]],
  ]) {
    send.mock.resetCalls();
    send.mock.mockImplementationOnce(() => count);
    assert.equal(keyboard.send(press('Ctrl', 'A')), false);
    assert.equal(send.mock.callCount(), count ? 2 : 1);
    if (count)
      assert.deepEqual(
        events(1),
        expected.map((vk) => [vk, 0, 2]),
      );
  }
  send.mock.resetCalls();
  send.mock.mockImplementationOnce(() => 3);
  assert.equal(keyboard.send(type('ABC')), false);
  assert.equal(send.mock.callCount(), 2);
  assert.deepEqual(events(1), [[0, 66, 6]]);
});
