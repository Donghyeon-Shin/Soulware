import type { VRM } from '@pixiv/three-vrm';
import { MathUtils, type Vector2 } from 'three';

// 줄마다 들여쓰기와 읽는 속도를 다르게 한다. 긴 줄에서는 앞부분을 한 번 다시 본다.
const codeLines = [
  { y: 0.24, pauseMs: 330, stops: [-0.78, -0.45, -0.12, 0.27, 0.61] },
  { y: 0.43, pauseMs: 290, stops: [-0.56, -0.19, 0.14, 0.37] },
  { y: 0.62, pauseMs: 340, stops: [-0.39, -0.08, 0.29, 0.67, 0.21, 0.53, 0.79] },
  { y: 0.82, pauseMs: 310, stops: [-0.56, -0.23, 0.12, 0.12] },
];
const cycleMs = codeLines.reduce((sum, line) => sum + line.pauseMs * line.stops.length, 0);

export function updateReadingGaze(target: Vector2, elapsedMs: number) {
  let time = elapsedMs % cycleMs;
  for (const line of codeLines) {
    const index = Math.floor(time / line.pauseMs);
    if (index < line.stops.length) {
      target.set(line.stops[index], line.y);
      return;
    }
    time -= line.pauseMs * line.stops.length;
  }
}

export function applyFocusPose(vrm: VRM, progress: number) {
  const bones = vrm.humanoid.normalizedHumanBones;
  const lean = MathUtils.smoothstep(progress, 0, 1);

  // 상체를 화면 쪽으로 숙이고, 눈이 한 줄을 읽을 때 고개는 조금만 따라간다.
  bones.spine.node.rotation.x = MathUtils.degToRad(-5 * lean);
  if (bones.chest) bones.chest.node.rotation.x -= MathUtils.degToRad(3 * lean);
  bones.head.node.rotation.y *= 1 - 0.7 * lean;
}
