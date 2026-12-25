import type { VRM } from '@pixiv/three-vrm';
import { Euler, MathUtils, Quaternion, Vector3, type Object3D } from 'three';

const { clamp, damp, degToRad, lerp, smoothstep } = MathUtils;
const fingers = [
  ['Index', 2],
  ['Middle', 57],
  ['Ring', 64],
  ['Little', 70],
] as const;

export function createPointingPose(vrm: VRM) {
  const bones = vrm.humanoid.normalizedHumanBones;
  const shoulder = new Vector3();
  const shoulderHeight = bones.leftUpperArm.node.getWorldPosition(shoulder).y;
  const modelRotation = vrm.scene.getWorldQuaternion(new Quaternion());
  const armSpace = new Quaternion();
  const upperRotation = new Quaternion();
  const lowerRotation = new Quaternion();
  const angles = new Euler(0, 0, 0, 'ZYX');
  let side: 'left' | 'right' = 'right';
  let raised = 0;
  let elevation = 0;
  let aim = 0;
  let forward = 0;
  let turn = 0;
  let tilt = 0;

  function followTarget(point: Vector3, progress: number, delta: number) {
    // 시선보다 조금 늦게 몸통을 돌리고, 팔을 바꾸는 동안에도 동작을 이어가도록 설정
    const weight = smoothstep(progress, 0.05, 1);
    turn = progress ? damp(turn, Math.tanh(point.x * 3.5), 4.5, delta) : 0;
    tilt = progress ? damp(tilt, Math.tanh((point.y - shoulderHeight) * 4), 5, delta) : 0;
    const yaw = turn * weight;
    const lean = degToRad(yaw * (3 - 2 * tilt));
    const spine = bones.spine.node.rotation;
    const chest = bones.chest?.node.rotation;
    spine.y = degToRad(6 * yaw);
    spine.z = lean;
    if (chest) {
      chest.y = degToRad(10 * yaw);
      chest.x += degToRad((4 * tilt - 1) * weight);
    }
    // 몸이 기울어도 고개는 조금 세우고, 팔은 아래로 늘어뜨리도록 설정
    bones.head.node.rotation.y -= degToRad(4 * yaw);
    bones.head.node.rotation.z -= lean * 0.6;
    bones.leftUpperArm.node.rotation.z -= lean * 0.65;
    bones.rightUpperArm.node.rotation.z -= lean * 0.65;

    // 팔을 바꿀 때는 팔꿈치를 살짝 접은 상태에서 다음 손을 들어 올리도록 설정
    const bend = degToRad((18 + 14 * (1 - Math.abs(turn))) * weight);
    bones.leftLowerArm.node.rotation.y -= bend;
    bones.rightLowerArm.node.rotation.y += bend;
  }

  return (point: Vector3, progress: number, delta: number, halfWidth: number) => {
    followTarget(point, progress, delta);
    if (progress === 0) {
      raised = 0;
      return;
    }

    // 정면에서 화면 왼쪽은 모델의 오른팔, 중앙 근처에서는 쓰던 팔을 유지하도록 설정
    const starting = raised === 0;
    if (starting) side = point.x < 0 ? 'right' : 'left';
    const sign = side === 'right' ? 1 : -1;
    const switching = point.x * sign > 0.045;
    const weight = smoothstep(progress, 0.12, 1);
    raised = Math.min(weight, clamp(raised + (switching ? -delta / 0.28 : delta / 0.42), 0, 1));
    if (!raised) return;

    const arm = smoothstep(raised, 0, 1);
    const clavicle = bones[`${side}Shoulder`]?.node;
    const upper = bones[`${side}UpperArm`].node;
    const lower = bones[`${side}LowerArm`].node;
    const hand = bones[`${side}Hand`].node;
    if (clavicle) {
      const lift = smoothstep(raised, 0, 0.75);
      clavicle.rotation.z = lerp(clavicle.rotation.z, degToRad((3 + 5 * tilt) * sign), lift);
      clavicle.rotation.y = degToRad(6 * sign * lift);
    }

    // 폭이 좁으면 팔을 앞으로 더 뻗어서 양옆으로 손이 잘리지 않도록 설정
    const narrow = 1 - smoothstep(halfWidth, 0.38, 0.52);
    const upperForward = degToRad(18 + 20 * narrow);
    if (!switching) {
      upper.getWorldPosition(shoulder);
      const x = (shoulder.x - point.x) * sign;
      const y = point.y - shoulder.y;
      // 위팔은 몸 옆에 살짝 내리고, 팔꿈치에서 목표를 향해 아래팔을 들도록 설정
      const lift = Math.atan2(y, Math.max(x, 0.05));
      elevation = damp(elevation, degToRad(-37) + lift * 0.25, 10, delta);
      const length = lower.position.length() * Math.cos(upperForward);
      const dx = x - length * Math.cos(elevation);
      const dy = y - length * Math.sin(elevation);
      // 몸에 가까운 곳을 가리킬 때 팔이 뒤집히지 않도록 굽힘을 제한
      const reach = smoothstep(Math.hypot(dx, dy), 0.12, 0.48);
      const direction = Math.atan2(dy, Math.max(dx, 0.025 - Math.abs(dy) * 0.85));
      // 가까운 목표일수록 검지와 팔꿈치의 높이 차이를 보정하고, 급회전을 막도록 설정
      const angle = direction - degToRad(4) * (1 - reach);
      const step = clamp(damp(aim, angle, 12, delta) - aim, -4 * delta, 4 * delta);
      aim = starting ? angle : aim + step;
      const down = smoothstep(-aim, 0.6, 1.42);
      const bend = Math.max(66 - 42 * reach, 24 + 30 * narrow, 24 + 34 * down);
      forward = damp(forward, degToRad(bend), 10, delta);
    }

    const twist = clamp(aim - elevation, degToRad(-25), degToRad(68));
    upperRotation.setFromEuler(angles.set(twist, upperForward * sign, elevation * sign));
    const roll = degToRad(58 - 30 * smoothstep(-aim, 0.6, 1.42));
    lowerRotation.setFromEuler(angles.set(roll, forward * sign, aim * sign));
    // 몸통과 어깨가 돌아간 만큼 보정해 검지는 계속 목표를 향하도록 설정
    upper.parent!.getWorldQuaternion(armSpace).invert().multiply(modelRotation);
    upperRotation.premultiply(armSpace);
    lowerRotation.premultiply(armSpace);
    upper.quaternion.slerp(upperRotation, smoothstep(raised, 0, 0.9));
    lowerRotation.premultiply(upperRotation.invert());
    lower.quaternion.slerp(lowerRotation, arm);
    hand.rotation.z = lerp(hand.rotation.z, degToRad(4 * sign), arm);

    // 검지는 펴고 나머지 손가락은 새끼손가락 쪽으로 갈수록 깊게 말아 쥐도록 설정
    function curl(joint: { node: Object3D } | undefined, degrees: number) {
      if (!joint) return;
      const rotation = joint.node.rotation;
      rotation.z = lerp(rotation.z, degToRad(-degrees * sign), arm);
    }
    curl(bones[`${side}ThumbMetacarpal`], 23);
    curl(bones[`${side}ThumbProximal`], 24);
    for (const [finger, bend] of fingers) {
      curl(bones[`${side}${finger}Proximal`], bend);
      curl(bones[`${side}${finger}Intermediate`], bend * 1.25);
      curl(bones[`${side}${finger}Distal`], bend * 0.6);
    }
  };
}
