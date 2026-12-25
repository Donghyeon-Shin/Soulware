import type { VRM } from '@pixiv/three-vrm';
import { MathUtils } from 'three';

const { degToRad } = MathUtils;

// 매 프레임 팔을 내린 자세에서 시작해 고민과 집중 동작을 섞음
export function applyIdlePose(vrm: VRM, breath: number) {
  const bones = vrm.humanoid.normalizedHumanBones;
  const lift = 2 * breath;
  const shoulder = degToRad(6 - lift);
  const upperArm = degToRad(68 + lift);
  const elbow = degToRad(12);
  const wrist = degToRad(16);

  // 어깨가 올라갈 때 위팔 각도를 보정해 손이 옆으로 벌어지지 않도록 설정
  bones.leftShoulder?.node.rotation.set(0, 0, shoulder);
  bones.rightShoulder?.node.rotation.set(0, 0, -shoulder);
  bones.leftUpperArm.node.rotation.set(0, 0, upperArm, 'ZYX');
  bones.rightUpperArm.node.rotation.set(0, 0, -upperArm, 'ZYX');
  bones.leftLowerArm.node.rotation.set(0, -elbow, 0, 'ZYX');
  bones.rightLowerArm.node.rotation.set(0, elbow, 0, 'ZYX');
  bones.leftHand.node.rotation.set(0, 0, wrist, 'ZYX');
  bones.rightHand.node.rotation.set(0, 0, -wrist, 'ZYX');
}
