import type { VRM } from '@pixiv/three-vrm';
import * as THREE from 'three';
import type { KeyContact } from './keyboard';

const { degToRad, lerp, smoothstep } = THREE.MathUtils;

// 줄마다 들여쓰기와 읽는 속도를 다르게 설정 (긴 줄에서는 앞부분을 한 번 다시 보도록 설정)
const codeLines = [
  { y: 0.24, pauseMs: 330, stops: [-0.78, -0.45, -0.12, 0.27, 0.61] },
  { y: 0.43, pauseMs: 290, stops: [-0.56, -0.19, 0.14, 0.37] },
  { y: 0.62, pauseMs: 340, stops: [-0.39, -0.08, 0.29, 0.67, 0.21, 0.53, 0.79] },
  { y: 0.82, pauseMs: 310, stops: [-0.56, -0.23, 0.12, 0.12] },
];
const readingCycleMs = codeLines.reduce((sum, line) => sum + line.pauseMs * line.stops.length, 0);

export function updateReadingGaze(target: THREE.Vector2, elapsedMs: number) {
  let time = elapsedMs % readingCycleMs;
  for (const line of codeLines) {
    const index = Math.floor(time / line.pauseMs);
    if (index < line.stops.length) {
      target.set(line.stops[index], line.y);
      return;
    }
    time -= line.pauseMs * line.stops.length;
  }
}

export function applyFocusPose(vrm: VRM, progress: number, timeMs: number, breath: number) {
  const bones = vrm.humanoid.normalizedHumanBones;
  const lean = smoothstep(progress, 0, 1);

  // 상체를 화면 쪽으로 숙이고, 눈이 한 줄을 읽을 때 고개는 조금만 따라감
  bones.spine.node.rotation.x = degToRad(-5 * lean);
  if (bones.chest) bones.chest.node.rotation.x -= degToRad(3 * lean);
  bones.head.node.rotation.y *= 1 - 0.7 * lean;
  return typeOnKeyboard(vrm, progress, timeMs, breath);
}

// 손 위치
const fingers = [
  { name: 'Index', spread: 8, rest: 37, pressed: 45 },
  { name: 'Middle', spread: 2, rest: 28, pressed: 34 },
  { name: 'Ring', spread: -3, rest: 29, pressed: 36 },
  { name: 'Little', spread: -9, rest: 37, pressed: 45 },
] as const;

// 손가락과 한 번 누르고 뗄 때까지의 시간(ms)
const typing = [
  ['rightIndex', 175],
  ['leftMiddle', 145],
  ['rightRing', 160],
  ['leftIndex', 195],
  ['', 220],
  ['rightMiddle', 155],
  ['leftRing', 140],
  ['rightIndex', 180],
  ['', 460],
  ['leftIndex', 170],
  ['rightLittle', 190],
  ['leftMiddle', 145],
  ['rightIndex', 135],
  ['leftLittle', 205],
  ['', 320],
] as const;
const typingCycleMs = typing.reduce((sum, [, duration]) => sum + duration, 0);

function typeOnKeyboard(vrm: VRM, progress: number, timeMs: number, breath: number) {
  const bones = vrm.humanoid.normalizedHumanBones;
  const reach = smoothstep(progress, 0, 0.83);
  let time = Math.max(0, timeMs - 680) % typingCycleMs;
  let active = '';
  let press = 0;
  let contactMs = 0;
  for (const [name, duration] of typing) {
    if (time < duration) {
      active = name;
      const phase = time / duration;
      press = Math.sin(Math.PI * phase) ** 2 * smoothstep(progress, 0.9, 1);
      // 손끝이 거의 다 내려간 순간부터 유리에 빛이 맺히도록 설정 (이펙트)
      contactMs = Math.round(timeMs - time + duration * 0.42);
      break;
    }
    time -= duration;
  }

  let contact: KeyContact | undefined;
  for (const side of ['left', 'right'] as const) {
    const sign = side === 'right' ? 1 : -1;
    const shift = 0.7 * Math.sin(timeMs * 0.0025 + sign) + 0.3 * Math.sin(timeMs * 0.0041 - sign);
    const tap = active.startsWith(side) ? press : 0;
    const shoulder = bones[`${side}Shoulder`]?.node.rotation;
    const upper = bones[`${side}UpperArm`].node.rotation;
    const elbow = bones[`${side}LowerArm`].node.rotation;
    const wrist = bones[`${side}Hand`].node.rotation;

    // 양쪽 팔을 거울처럼 구부려 손바닥이 아래를 향하게 설정
    function rotate(joint: THREE.Euler, x: number, y: number, z: number) {
      joint.set(
        lerp(joint.x, degToRad(x), reach),
        lerp(joint.y, degToRad(y * sign), reach),
        lerp(joint.z, degToRad(z * sign), reach),
        'ZYX',
      );
    }
    if (shoulder) shoulder.z = lerp(shoulder.z, degToRad(-6 * sign), reach);
    // 팔꿈치를 살짝 벌린 채 가운데 줄을 짚고 누르는 쪽 손목만 조금 따라감
    rotate(upper, -2.5 + 2 * shift, 13, -52 + 2 * shift);
    rotate(elbow, -54, 109 + 1.1 * breath - 0.9 * shift, 0);
    rotate(wrist, -2, -3 + shift, -6 - 1.5 * tap);

    function bend(joint: THREE.Object3D | undefined, angle: number, spread = 0) {
      if (!joint) return;
      // 오른손은 고민 자세에서 넘어오는 중인 경우 모션 추가 설정
      const fromY = side === 'right' ? joint.rotation.y : 0;
      const fromZ = side === 'right' ? joint.rotation.z : 0;
      joint.rotation.y = lerp(fromY, degToRad(spread * sign), reach);
      joint.rotation.z = lerp(fromZ, degToRad(-angle * sign), reach);
    }

    bend(bones[`${side}ThumbMetacarpal`]?.node, 22);
    bend(bones[`${side}ThumbProximal`]?.node, 10);
    for (const finger of fingers) {
      const name = `${side}${finger.name}` as const;
      const down = active === name ? press : 0;
      bend(bones[`${name}Proximal`]?.node, lerp(finger.rest, finger.pressed, down), finger.spread);
      bend(bones[`${name}Intermediate`]?.node, 25 + 2 * down);
      const tip = bones[`${name}Distal`]?.node;
      bend(tip, 14);
      if (tip && active === name && timeMs >= contactMs) {
        const position = tip.localToWorld(new THREE.Vector3(0.014 * sign, 0, 0));
        contact = { side, position, contactMs };
      }
    }
  }
  return contact;
}
