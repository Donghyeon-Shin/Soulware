import { VRMExpression, VRMExpressionMorphTargetBind, type VRM } from '@pixiv/three-vrm';
import { MathUtils } from 'three';

// 표정 옵션
export const faceOptions = [
  { name: 'neutral', label: '기본' },
  { name: 'relaxed', label: '미소' },
  { name: 'happy', label: '기쁨' },
  { name: 'sad', label: '슬픔' },
  { name: 'angry', label: '화남' },
] as const;

export type FacePreview = {
  expression: (typeof faceOptions)[number]['name'];
  speaking: boolean;
};

// 마누카는 감정마다 입 모양도 들어 있다. 모음을 덧씌우지 않도록 합치기 전에 분리하기
export function separateMouthShapes(vrm: VRM) {
  const manager = vrm.expressionManager;
  if (!manager) return;

  for (const { name } of faceOptions) {
    const face = manager.getExpression(name);
    if (!face) continue;
    const mouth = face.binds.find((bind) => {
      if (!(bind instanceof VRMExpressionMorphTargetBind)) return false;
      const shapes = bind.primitives[0].morphTargetDictionary;
      return Object.entries(shapes ?? {}).some(
        ([key, index]) => index === bind.index && key.startsWith('mouth_'),
      );
    });
    if (!mouth) continue;

    const lips = new VRMExpression(name + 'Mouth');
    face.deleteBind(mouth);
    lips.addBind(mouth);
    manager.registerExpression(lips);
  }
}

function createBlinkTimer() {
  const closeMs = 90;
  const openAt = closeMs + 40;
  const endMs = openAt + 150;
  const blinkDelay = () => MathUtils.randInt(2500, 5500);
  let nextBlink = blinkDelay();

  return (elapsedMs: number) => {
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

// 말하기 미리보기. 빈 모음은 입을 다물고 잠깐 쉬는 구간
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

  return (preview: FacePreview, elapsedMs: number, delta: number, thinkingProgress = 0) => {
    const blink = blinkAt(elapsedMs);
    // 고민할 때 화남을 70% 섞는다. 기쁨 표정은 감은 눈을 유지한다.
    const frown =
      preview.expression === 'happy' ? 0 : 0.7 * MathUtils.smoothstep(thinkingProgress, 0, 0.75);
    const vowel = preview.speaking
      ? demoSpeech.find((step) => speakingMs < step.untilMs)?.vowel
      : undefined;
    speakingMs = preview.speaking ? (speakingMs + delta * 1000) % durationMs : 0;

    const moveMouth = (name: string, target: number) => {
      const current = manager.getValue(name) ?? 0;
      manager.setValue(name, MathUtils.damp(current, target, 22, delta));
    };

    for (const { name } of faceOptions) {
      if (name === 'neutral') continue;
      const selected = preview.expression === name;
      const target = MathUtils.lerp(selected ? 1 : 0, name === 'angry' ? 1 : 0, frown);
      weights[name] = MathUtils.damp(weights[name], target, 14, delta);
      // 기쁨은 이미 눈을 감은 표정이므로 눈깜빡임 제외
      manager.setValue(name, weights[name] * (name === 'happy' ? 1 : 1 - blink));
      moveMouth(name + 'Mouth', preview.speaking ? 0 : target);
    }
    manager.setValue('blink', blink * (1 - weights.happy));
    for (const shape of manager.mouthExpressionNames) {
      moveMouth(shape, shape === vowel ? 0.85 : 0);
    }
    manager.update();
  };
}
