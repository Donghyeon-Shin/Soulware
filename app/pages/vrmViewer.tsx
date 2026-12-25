import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { VRMLoaderPlugin, VRMUtils, type VRM } from '@pixiv/three-vrm';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import '../app.css';

// 들숨 1.8초, 날숨 2.6초. 숨을 내쉬면 기본 자세로
function breathAt(elapsedMs: number) {
  const time = Math.max(0, elapsedMs) % 4400;
  return time < 1800
    ? THREE.MathUtils.smoothstep(time, 0, 1800)
    : 1 - THREE.MathUtils.smoothstep(time, 1800, 4400);
}

// 기본 자세
function applyIdlePose(vrm: VRM, headTurn: THREE.Vector2, elapsedMs = 0) {
  const bones = vrm.humanoid.normalizedHumanBones;
  const breath = breathAt(elapsedMs);
  const lift = 2 * breath;
  const shoulder = THREE.MathUtils.degToRad(6 - lift);
  const upperArm = THREE.MathUtils.degToRad(68 + lift);
  const elbow = THREE.MathUtils.degToRad(12);
  const wrist = THREE.MathUtils.degToRad(16);

  // 호흡으로 인한 움직임에 고개를 돌리는 각도를 더한다.
  if (bones.chest) bones.chest.node.rotation.x = THREE.MathUtils.degToRad(-1.2 * breath);
  const nod = 0.8 * breathAt(elapsedMs - 180);

  // 고개 돌리는 각도
  bones.head.node.rotation.x = THREE.MathUtils.degToRad(nod - headTurn.y * 7);
  bones.head.node.rotation.y = THREE.MathUtils.degToRad(headTurn.x * 13);

  // 어깨가 올라갈 때 위팔 각도를 보정해 손이 옆으로 벌어지지 않게 함
  bones.leftShoulder?.node.rotation.set(0, 0, shoulder);
  bones.rightShoulder?.node.rotation.set(0, 0, -shoulder);
  bones.leftUpperArm.node.rotation.z = upperArm;
  bones.rightUpperArm.node.rotation.z = -upperArm;
  bones.leftLowerArm.node.rotation.y = -elbow;
  bones.rightLowerArm.node.rotation.y = elbow;
  bones.leftHand.node.rotation.z = wrist;
  bones.rightHand.node.rotation.z = -wrist;
  vrm.humanoid.update();
}

// 눈 깜빡임
function createBlinkUpdater(vrm: VRM) {
  const expressions = vrm.expressionManager;
  if (!expressions?.getExpression('blink')) return;

  const closeMs = 90;
  const openAt = closeMs + 40;
  const endMs = openAt + 150;
  const blinkDelay = () => THREE.MathUtils.randInt(2500, 5500);
  let nextBlink = blinkDelay();

  return (elapsedMs: number) => {
    const elapsed = elapsedMs - nextBlink;
    if (elapsed < 0) return;

    // 눈을 빠르게 감고 잠시 멈춘 뒤 조금 더 천천히 뜨는 애니메이션
    const weight =
      elapsed < closeMs
        ? THREE.MathUtils.smoothstep(elapsed, 0, closeMs)
        : 1 - THREE.MathUtils.smoothstep(elapsed, openAt, endMs);
    expressions.setValue('blink', weight);
    expressions.update();
    if (elapsed >= endMs) nextBlink = elapsedMs + blinkDelay();
  };
}

function VrmViewer() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [message, setMessage] = useState('모델을 불러오고 있어요.');

  useEffect(() => {
    const surface = canvas.current!;
    let disposed = false;
    let renderer: THREE.WebGLRenderer | undefined;
    let observer: ResizeObserver | undefined;
    let avatar: VRM | undefined;
    let frame = 0;

    async function showModel() {
      const loader = new GLTFLoader();
      loader.register((parser) => new VRMLoaderPlugin(parser));
      const gltf = await loader.loadAsync('vrm://local/avatar');
      const vrm: VRM = gltf.userData.vrm;
      if (disposed) return VRMUtils.deepDispose(gltf.scene);
      if (!vrm) throw new Error('VRM 모델을 찾을 수 없어요.');
      avatar = vrm;

      VRMUtils.rotateVRM0(vrm);
      // 얼굴의 수백 개 셰이프키를 VRM 표정 단위로 합쳐 GPU 사용량을 줄인다.
      VRMUtils.combineMorphs(vrm);
      const scene = new THREE.Scene();
      const light = new THREE.DirectionalLight(0xffffff, 1.4);
      light.position.set(1, 2, 3);
      scene.add(vrm.scene, light, new THREE.AmbientLight(0xffffff, 0.85));

      const view = new THREE.WebGLRenderer({ canvas: surface, alpha: true, antialias: true });
      renderer = view;
      view.setPixelRatio(Math.min(window.devicePixelRatio, 2));

      const bounds = new THREE.Box3().setFromObject(vrm.scene, true);
      const center = bounds.getCenter(new THREE.Vector3());
      const modelHeight = bounds.max.y - bounds.min.y;
      // 손동작을 위해 처음 T 자세에서 양팔을 펼친 폭의 90% 기준으로 잡음
      const gestureWidth = (bounds.max.x - bounds.min.x) * 0.9;

      const target = new THREE.Vector2();
      const eyes = new THREE.Vector2();
      const headTurn = new THREE.Vector2();
      applyIdlePose(vrm, headTurn);

      // 정면을 볼 때의 눈높이를 기준으로 커서 방향을 계산
      const eyeY = vrm.humanoid.getRawBoneNode('leftEye')?.getWorldPosition(new THREE.Vector3()).y;
      let eyeLevel = 0.5;
      function updateGazeTarget() {
        const cursor = window.vrmCursor.getPosition();
        if (!cursor) return;
        const { x, y } = cursor;
        const range = y < eyeLevel ? eyeLevel : 1 - eyeLevel;
        // 창 밖에서도 거리에 따라 조금씩 더 돌아가되 최대 각도를 넘지 않게 설정
        target.set(Math.tanh(x * 2 - 1), Math.tanh((y - eyeLevel) / range));
      }

      const camera = new THREE.OrthographicCamera();
      camera.position.set(center.x, bounds.max.y, center.z + 3);
      const render = () => view.render(scene, camera);

      function resize() {
        const { clientWidth: width, clientHeight: height } = surface;
        if (!width || !height) return;
        const aspect = width / height;
        const portraitHeight = THREE.MathUtils.clamp(
          gestureWidth / aspect,
          modelHeight * 0.28,
          modelHeight * 0.4,
        );
        camera.top = portraitHeight * 0.04;
        if (eyeY !== undefined) eyeLevel = (bounds.max.y + camera.top - eyeY) / portraitHeight;
        camera.bottom = camera.top - portraitHeight;
        camera.right = (portraitHeight * aspect) / 2;
        camera.left = -camera.right;
        camera.updateProjectionMatrix();
        view.setSize(width, height, false);
        render();
      }

      // 호흡, 시선, 깜빡임을 같은 프레임에 반영하고 초당 최대 30번만 그린다.
      const updateBlink = createBlinkUpdater(vrm);
      const start = performance.now();
      let lastFrame = start;
      function animate(now: number) {
        frame = requestAnimationFrame(animate);
        if (now - lastFrame < 1000 / 30) return;
        const delta = Math.min((now - lastFrame) / 1000, 0.1);
        lastFrame = now;
        const elapsed = now - start;

        // 눈이 먼저 움직이고 고개는 천천히 따라온다.
        updateGazeTarget();
        eyes.lerp(target, 1 - Math.exp(-18 * delta));
        headTurn.lerp(target, 1 - Math.exp(-5 * delta));
        applyIdlePose(vrm, headTurn, elapsed);
        if (vrm.lookAt) {
          // 마누카는 시선 입력 90도를 실제 눈 회전 10도로 변환한다.
          vrm.lookAt.yaw = eyes.x * 80;
          vrm.lookAt.pitch = eyes.y * 55;
          vrm.lookAt.update(delta);
        }
        updateBlink?.(elapsed);
        render();
      }

      resize();
      observer = new ResizeObserver(resize);
      observer.observe(surface);
      frame = requestAnimationFrame(animate);
      setMessage('');
    }

    showModel().catch((error) => {
      if (disposed) return;
      console.error('[VRM] 모델 표시 실패', error);
      setMessage(
        avatar
          ? '모델을 그릴 수 없어요. 그래픽 설정을 확인해 주세요.'
          : '모델을 불러올 수 없어요. model/vrm/MANUKA.vrm 파일을 확인해 주세요.',
      );
    });
    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      observer?.disconnect();
      if (avatar) VRMUtils.deepDispose(avatar.scene);
      renderer?.dispose();
    };
  }, []);

  return (
    <main className='relative grid h-screen place-items-center bg-[radial-gradient(ellipse_at_50%_40%,#364947,#111618)]'>
      <canvas ref={canvas} className='absolute inset-0 size-full' aria-label='마누카 VRM 모델' />
      {message && (
        <p role='status' className='p-6 text-center'>
          {message}
        </p>
      )}
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<VrmViewer />);
