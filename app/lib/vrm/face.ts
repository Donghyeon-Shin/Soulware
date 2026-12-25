import { VRMExpression, VRMExpressionMorphTargetBind, type VRM } from '@pixiv/three-vrm';
import { MathUtils } from 'three';
import type { FaceState } from '../status/avatar';
import { faceOptions } from '../status/expression.ts';

// 깜빡일 때 눈썹은 유지하고, 말할 때는 입에만 모음을 적용한다.
export function separateFaceShapes(vrm: VRM) {
  const manager = vrm.expressionManager;
  if (!manager) return;

  for (const { name } of faceOptions) {
    const face = manager.getExpression(name);
    if (!face) continue;
    for (const [prefix, part] of [
      ['mouth_', 'Mouth'],
      ['brow_', 'Brow'],
    ]) {
      const binds = face.binds.filter((bind) => {
        if (!(bind instanceof VRMExpressionMorphTargetBind)) return false;
        const shapes = bind.primitives[0].morphTargetDictionary;
        return Object.entries(shapes ?? {}).some(
          ([key, index]) => index === bind.index && key.startsWith(prefix),
        );
      });
      if (!binds.length) continue;
      const expression = new VRMExpression(name + part);
      for (const bind of binds) {
        face.deleteBind(bind);
        expression.addBind(bind);
      }
      manager.registerExpression(expression);
    }
  }
}

function createBlinkTimer() {
  const closeMs = 90;
  const openAt = closeMs + 40;
  const endMs = openAt + 150;
  const blinkDelay = () => MathUtils.randInt(2500, 5500);
  let nextBlink: number | undefined;

  return (elapsedMs: number, happy: boolean) => {
    // 크게 웃는 동안에는 진행 중인 깜빡임도 취소하고, 웃음이 끝나면 새로 예약한다.
    if (happy) {
      nextBlink = undefined;
      return 0;
    }
    nextBlink ??= elapsedMs + blinkDelay();
    const elapsed = elapsedMs - nextBlink;
    if (elapsed < 0) return 0;
    if (elapsed >= endMs) {
      nextBlink = elapsedMs + blinkDelay();
      return 0;
    }
    // 빠르게 감고 잠시 멈춘 뒤 조금 더 천천히 뜨기
    return elapsed < closeMs
      ? MathUtils.smoothstep(elapsed, 0, closeMs)
      : 1 - MathUtils.smoothstep(elapsed, openAt, endMs);
  };
}

// 말하기 미리보기
const demoSpeech = [
  // 모음 시간 설정
  { untilMs: 160, vowel: 'aa' },
  { untilMs: 310, vowel: 'ih' },
  { untilMs: 405, vowel: '' },
  { untilMs: 590, vowel: 'ee' },
  { untilMs: 810, vowel: 'oh' },
  { untilMs: 1160, vowel: '' },
  { untilMs: 1330, vowel: 'ou' },
  { untilMs: 1510, vowel: 'ih' },
  { untilMs: 1640, vowel: '' },
  { untilMs: 1870, vowel: 'aa' },
  { untilMs: 2040, vowel: 'ee' },
  { untilMs: 2400, vowel: '' },
];

// 표정 업데이트
export function createFaceUpdater(vrm: VRM) {
  const manager = vrm.expressionManager;
  if (!manager) return;
  const blinkAt = createBlinkTimer();
  const weights = { relaxed: 0, happy: 0, sad: 0, angry: 0 };
  const durationMs = demoSpeech[demoSpeech.length - 1].untilMs;
  let speakingMs = 0;

  return (face: FaceState, elapsedMs: number, delta: number, frown: number) => {
    const happy = face.expression === 'happy';
    const blink = blinkAt(elapsedMs, happy);
    // 이미 감은 눈을 다시 뜨지 않고 웃는 눈으로 이어간다.
    if (happy) weights.happy = Math.max(weights.happy, manager.getValue('blink') ?? 0);
    const frownWeight = happy ? 0 : frown;
    const demo = face.speaking && !face.mouth;
    const vowel = demo
      ? demoSpeech.find((step) => speakingMs < step.untilMs)?.vowel
      : face.mouth?.vowel;
    const volume = face.mouth?.volume ?? 0.85;
    speakingMs = demo ? (speakingMs + delta * 1000) % durationMs : 0;

    const moveMouth = (name: string, target: number) => {
      const current = manager.getValue(name) ?? 0;
      const speed = face.mouth ? 42 : 22; // 입 모양 변경 속도 설정
      manager.setValue(name, MathUtils.damp(current, target, speed, delta));
    };

    // 감정이 들어올 때는 빠르게, 기본 표정으로 돌아갈 때는 부드럽게 전환한다.
    const speed = face.expression === 'neutral' ? 14 : 28;
    for (const { name } of faceOptions) {
      if (name === 'neutral') continue;
      const selected = face.expression === name;
      const target = MathUtils.lerp(selected ? 1 : 0, name === 'angry' ? 1 : 0, frownWeight);
      weights[name] = MathUtils.damp(weights[name], target, speed, delta);
      manager.setValue(name, weights[name] * (1 - blink));
      manager.setValue(name + 'Brow', weights[name]);
      moveMouth(name + 'Mouth', face.speaking ? 0 : target);
    }
    manager.setValue('blink', blink);
    for (const shape of manager.mouthExpressionNames) {
      moveMouth(shape, shape === vowel ? volume : 0);
    }
    manager.update();
  };
}
