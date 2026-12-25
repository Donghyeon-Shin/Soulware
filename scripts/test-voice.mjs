import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createExpressionTracker } from '../app/lib/status/expression.ts';
import { createFaceUpdater } from '../app/lib/vrm/face.ts';
import { createVoiceInstructions } from '../src/main/voice.ts';

const input = 'session.input_transcript.delta';
const output = 'session.output_transcript.delta';

function decision(id, type, choice) {
  return {
    source_event_id: id,
    source_event_type: type,
    delegation_id: null,
    event: {
      type: 'decision.completed',
      decision: { answers: [{ name: 'expression', type: 'choice', choice }] },
    },
  };
}

test('이어지는 세션에서 첫인사 지침은 바꾸고 본론과 작업 규칙은 유지한다', () => {
  let previous = createVoiceInstructions();
  for (let i = 0; i < 10; i++) {
    const next = createVoiceInstructions();
    assert.notEqual(next, previous);
    assert.equal(next.split('첫인사')[0], previous.split('첫인사')[0]);
    assert.match(next, /질문을 덧붙이지 마/);
    assert.match(next, /본론에 바로 반응/);
    previous = next;
  }
});

test('답변을 시작해도 직전 사용자 반응을 살리되 새 판정이나 끼어들기 이후에는 덮어쓰지 않는다', () => {
  const tracker = createExpressionTracker();
  tracker.remember('a', input, '나 합격했어!');
  tracker.remember('b', output, '와!');
  assert.equal(tracker.read(decision('a', input, 'happy')), 'happy');
  tracker.remember('c', input, '아니');
  assert.equal(tracker.read(decision('b', output, 'angry')), undefined);
  tracker.remember('d', output, '아…');
  assert.equal(tracker.read(decision('d', output, 'sad')), 'sad');
  assert.equal(tracker.read(decision('c', input, 'angry')), undefined);
});

test('AI 자막에 나뉘어 온 웃음은 즉시 반영하고 중립이나 미소로 바로 끊지 않는다', (t) => {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const tracker = createExpressionTracker();
  assert.equal(tracker.remember('a', input, '하하'), undefined);
  assert.equal(tracker.remember('b', output, '하'), undefined);
  now = 120;
  assert.equal(tracker.remember('c', output, '하!'), 'happy');
  assert.equal(tracker.read(decision('b', output, 'angry')), undefined);
  assert.equal(tracker.read(decision('c', output, 'neutral')), undefined);
  now += 300;
  tracker.remember('d', output, '진짜');
  assert.equal(tracker.read(decision('d', output, 'relaxed')), undefined);
  now += 600;
  tracker.remember('e', output, '그러네.');
  assert.equal(tracker.read(decision('e', output, 'neutral')), 'neutral');
  assert.equal(tracker.remember('f', output, '축하하고 싶어!'), undefined);
});

test('웃을 때 30fps 세 프레임 안에 눈이 충분히 웃고, 입은 음성을 따른다', () => {
  const weights = new Map();
  const update = createFaceUpdater({
    expressionManager: {
      getValue: (name) => weights.get(name),
      setValue: (name, weight) => weights.set(name, weight),
      mouthExpressionNames: ['aa'],
      update() {},
    },
  });
  const face = { expression: 'happy', speaking: true, mouth: { vowel: 'aa', volume: 0.6 } };
  for (let frame = 1; frame <= 3; frame++) update(face, (frame * 1000) / 30, 1 / 30, 0);
  assert.ok(weights.get('happy') > 0.9);
  assert.equal(weights.get('blink'), 0);
  assert.equal(weights.get('happyMouth'), 0);
  assert.ok(weights.get('aa') > 0.55);
});
