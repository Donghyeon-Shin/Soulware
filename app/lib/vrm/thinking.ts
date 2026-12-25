import type { VRM } from '@pixiv/three-vrm';
import { MathUtils } from 'three';

const { degToRad, lerp, smoothstep } = MathUtils;
type Finger = 'Index' | 'Middle' | 'Ring' | 'Little';

// 고민할 때 화남 표정을 70% 섞음
export function thinkingFrown(progress: number) {
  return 0.7 * smoothstep(progress, 0, 0.75);
}

// 기본 자세를 적용한 뒤 호출. 진행률이 0이면 팔과 손가락도 원래대로 돌아감
export function applyThinkingPose(vrm: VRM, progress: number) {
  const bones = vrm.humanoid.normalizedHumanBones;
  const arm = smoothstep(progress, 0, 1);
  const wrist = smoothstep(progress, 0.14, 1);
  const fingers = smoothstep(progress, 0, 0.7);
  bones.head.node.rotation.z = degToRad(6 * arm);

  // 팔꿈치를 앞으로 접고 손목이 조금 늦게 턱 쪽으로 돌아오도록 설정
  const shoulder = bones.rightShoulder?.node.rotation;
  const upper = bones.rightUpperArm.node.rotation;
  const lower = bones.rightLowerArm.node.rotation;
  const hand = bones.rightHand.node.rotation;
  if (shoulder) shoulder.z = lerp(shoulder.z, degToRad(-5), arm);
  upper.set(degToRad(-8 * arm), degToRad(26 * arm), lerp(upper.z, degToRad(-56), arm), 'ZYX');
  lower.set(degToRad(49 * arm), lerp(lower.y, degToRad(130), arm), 0, 'ZYX');
  hand.set(0, degToRad(24 * wrist), lerp(hand.z, degToRad(-40), wrist), 'ZYX');

  // 검지는 턱을 향하게 하고 나머지 손가락은 가볍게 말아 쥐도록 설정
  const bend = (degrees: number) => degToRad(-degrees * fingers);
  function curl(finger: Finger, base: number, mid: number, tip: number) {
    bones[`right${finger}Proximal`]?.node.rotation.set(0, 0, bend(base));
    bones[`right${finger}Intermediate`]?.node.rotation.set(0, 0, bend(mid));
    bones[`right${finger}Distal`]?.node.rotation.set(0, 0, bend(tip));
  }
  curl('Index', 9, 23, 12);
  curl('Middle', 46, 68, 31);
  curl('Ring', 52, 75, 36);
  curl('Little', 58, 76, 39);
  bones.rightThumbMetacarpal?.node.rotation.set(0, bend(26), bend(10));
  bones.rightThumbProximal?.node.rotation.set(0, bend(18), bend(10));
  bones.rightThumbDistal?.node.rotation.set(0, bend(8), bend(12));
}
