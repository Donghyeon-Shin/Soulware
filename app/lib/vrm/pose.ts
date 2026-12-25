import type { VRM } from '@pixiv/three-vrm';
import { MathUtils, Vector2 } from 'three';
import { createFaceUpdater, type FaceState } from './face';
import { applyFocusPose, updateReadingGaze } from './focus';
import { applyIdlePose } from './idle';
import { createKeyboard } from './keyboard';
import { applyThinkingPose, thinkingFrown } from './thinking';

export type PoseState = FaceState & {
  pose: 'idle' | 'thinking' | 'focus';
};

type PoseFrame = {
  elapsedMs: number;
  delta: number; // 직전 프레임부터 흐른 시간(초)
  cursor?: { x: number; y: number };
  eyeLevel: number;
};

const { clamp, degToRad, smoothstep } = MathUtils;

// 들숨 1.8초, 날숨 2.6초
function breathAt(elapsedMs: number) {
  const time = Math.max(0, elapsedMs) % 4400;
  return time < 1800 ? smoothstep(time, 0, 1800) : 1 - smoothstep(time, 1800, 4400);
}

export function createPoseController(vrm: VRM) {
  const bones = vrm.humanoid.normalizedHumanBones;
  const keyboard = createKeyboard();
  const updateFace = createFaceUpdater(vrm);
  const target = new Vector2();
  const eyes = new Vector2();
  const headTurn = new Vector2();
  let thinkingProgress = 0;
  let focusProgress = 0;
  let readingMs = 0;

  function applyBody(elapsedMs: number) {
    const breath = breathAt(elapsedMs);
    const nod = 0.8 * breathAt(elapsedMs - 180);
    if (bones.chest) bones.chest.node.rotation.x = degToRad(-1.2 * breath);
    bones.head.node.rotation.x = degToRad(nod - headTurn.y * 7);
    bones.head.node.rotation.y = degToRad(headTurn.x * 13);

    // 진행률이 0일 때도 이전 자세에서 움직인 관절을 원래대로 돌려놓음
    applyIdlePose(vrm, breath);
    applyThinkingPose(vrm, thinkingProgress);
    const contact = applyFocusPose(vrm, focusProgress, readingMs, breath);
    keyboard.update(focusProgress, readingMs, contact);
    vrm.humanoid.update();
  }

  function update(state: PoseState, { elapsedMs, delta, cursor, eyeLevel }: PoseFrame) {
    const thinking = state.pose === 'thinking';
    const focusing = state.pose === 'focus';
    // 한 자세가 풀리는 동안 다음 자세를 시작할 수 있도록 각각 진행률을 유지
    thinkingProgress = clamp(thinkingProgress + (thinking ? delta / 0.85 : -delta / 0.7), 0, 1);
    focusProgress = clamp(focusProgress + (focusing ? delta / 0.6 : -delta / 0.5), 0, 1);
    readingMs = focusProgress > 0 ? readingMs + delta * 1000 : 0;

    if (thinking) target.set(-0.45, -0.65);
    else if (focusing) updateReadingGaze(target, readingMs);
    else if (cursor) {
      const { x, y } = cursor;
      const range = y < eyeLevel ? eyeLevel : 1 - eyeLevel;
      // 창 밖에서도 거리에 따라 조금씩 더 돌아가되 최대 각도를 넘지 않게 설정
      target.set(Math.tanh(x * 2 - 1), Math.tanh((y - eyeLevel) / range));
    }

    // 눈이 먼저 움직이고 고개는 천천히 따라오도록 설정
    eyes.lerp(target, 1 - Math.exp(-18 * delta));
    headTurn.lerp(target, 1 - Math.exp(-5 * delta));
    applyBody(elapsedMs);
    if (vrm.lookAt) {
      vrm.lookAt.yaw = eyes.x * 80;
      vrm.lookAt.pitch = eyes.y * 55;
      vrm.lookAt.update(delta);
    }
    // 눈 깜빡임과 말하기는 자세를 바꿔도 이어지도록 설정
    updateFace?.(state, elapsedMs, delta, thinkingFrown(thinkingProgress));
  }

  // Viewer가 눈높이를 측정하기 전에 기본 자세를 적용
  applyBody(0);
  return {
    update,
    keyboard,
    get focusProgress() {
      return focusProgress;
    },
  };
}
