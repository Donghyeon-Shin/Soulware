import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { VRMLoaderPlugin, VRMUtils, type VRM } from '@pixiv/three-vrm';
import { AudioLines, CodeXml, MessageCircleQuestionMark, Square } from 'lucide-react';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { Button } from '~/components/ui/button';
import {
  createFaceUpdater,
  faceOptions,
  separateMouthShapes,
  type FacePreview,
} from '~/lib/vrmFace';
import { applyFocusPose, updateReadingGaze } from '~/lib/vrmFocus';
import { createKeyboard } from '~/lib/vrmKeyboard';
import { applyThinkingPose } from '~/lib/vrmThinking';
import '../app.css';

// 들숨 1.8초, 날숨 2.6초. 숨을 내쉬면 기본 자세로
function breathAt(elapsedMs: number) {
  const time = Math.max(0, elapsedMs) % 4400;
  return time < 1800
    ? THREE.MathUtils.smoothstep(time, 0, 1800)
    : 1 - THREE.MathUtils.smoothstep(time, 1800, 4400);
}

// 기본 자세에 호흡과 동작을 더한다.
function applyPose(
  vrm: VRM,
  headTurn: THREE.Vector2,
  elapsedMs = 0,
  thinkingProgress = 0,
  focusProgress = 0,
) {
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
  bones.leftUpperArm.node.rotation.set(0, 0, upperArm, 'ZYX');
  bones.rightUpperArm.node.rotation.z = -upperArm;
  bones.leftLowerArm.node.rotation.set(0, -elbow, 0, 'ZYX');
  bones.rightLowerArm.node.rotation.y = elbow;
  bones.leftHand.node.rotation.set(0, 0, wrist, 'ZYX');
  bones.rightHand.node.rotation.z = -wrist;
  applyThinkingPose(vrm, thinkingProgress);
  applyFocusPose(vrm, focusProgress);
}

function VrmViewer() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [message, setMessage] = useState('모델을 불러오고 있어요.');
  // 표정 상태
  const [preview, setPreview] = useState<FacePreview>({ expression: 'neutral', speaking: false });
  const [motion, setMotion] = useState<'idle' | 'thinking' | 'focus'>('idle');
  const readPreview = useEffectEvent(() => ({ face: preview, motion }));

  useEffect(() => {
    const surface = canvas.current!;
    const scene = new THREE.Scene();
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
      // 입 모양 분리
      separateMouthShapes(vrm);
      // 얼굴의 수백 개 셰이프키를 VRM 표정 단위로 합쳐 GPU 사용량을 줄인다.
      VRMUtils.combineMorphs(vrm);
      const keyboard = createKeyboard(vrm);
      const light = new THREE.DirectionalLight(0xffffff, 1.4);
      light.position.set(1, 2, 3);
      scene.add(vrm.scene, keyboard.mesh, light, new THREE.AmbientLight(0xffffff, 0.85));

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
      applyPose(vrm, headTurn);
      vrm.humanoid.update();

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
      let focusProgress = 0;
      let aspect = 1;
      let idleHeight = 0;
      let focusHeight = 0;

      function render() {
        const zoom = THREE.MathUtils.smoothstep(focusProgress, 0, 1);
        const portraitHeight = THREE.MathUtils.lerp(idleHeight, focusHeight, zoom);
        camera.top = portraitHeight * 0.04;
        if (eyeY !== undefined) eyeLevel = (bounds.max.y + camera.top - eyeY) / portraitHeight;
        camera.bottom = camera.top - portraitHeight;
        camera.right = (portraitHeight * aspect) / 2;
        camera.left = -camera.right;
        camera.updateProjectionMatrix();
        view.render(scene, camera);
      }

      function resize() {
        const { clientWidth: width, clientHeight: height } = surface;
        if (!width || !height) return;
        aspect = width / height;
        idleHeight = THREE.MathUtils.clamp(
          gestureWidth / aspect,
          modelHeight * 0.28,
          modelHeight * 0.4,
        );
        // 키보드 아래로 나온 팔꿈치까지 버튼에 가리지 않도록 여유를 둔다.
        const controlsHeight = width < 680 ? 110 : 72;
        const available = Math.max(0.5, 0.96 - controlsHeight / height);
        const elbowMargin = 0.015;
        focusHeight = Math.max(
          idleHeight,
          (bounds.max.y - keyboard.bottom + elbowMargin) / available,
          keyboard.width / aspect,
        );
        view.setSize(width, height, false);
        render();
      }

      // 호흡, 시선, 표정을 같은 프레임에 반영
      const updateFace = createFaceUpdater(vrm);
      const start = performance.now();
      let lastFrame = start;
      let thinkingProgress = 0;
      let readingMs = 0;
      function animate(now: number) {
        frame = requestAnimationFrame(animate);
        if (now - lastFrame < 1000 / 30) return;
        const delta = Math.min((now - lastFrame) / 1000, 0.1);
        lastFrame = now;
        const elapsed = now - start;

        // 동작을 바꿔도 현재 자세에서 부드럽게 이어지도록 설정
        const state = readPreview();
        const thinking = state.motion === 'thinking';
        const focusing = state.motion === 'focus';
        const thinkingStep = thinking ? delta / 0.85 : -delta / 0.7;
        const focusStep = focusing ? delta / 0.6 : -delta / 0.5;
        thinkingProgress = THREE.MathUtils.clamp(thinkingProgress + thinkingStep, 0, 1);
        focusProgress = THREE.MathUtils.clamp(focusProgress + focusStep, 0, 1);

        if (focusProgress > 0) readingMs += delta * 1000;
        else readingMs = 0;
        if (thinking) target.set(-0.45, -0.65);
        else if (focusing) updateReadingGaze(target, readingMs);
        else updateGazeTarget();

        // 눈이 먼저 움직이고 고개는 천천히 따라오도록 설정
        eyes.lerp(target, 1 - Math.exp(-18 * delta));
        headTurn.lerp(target, 1 - Math.exp(-5 * delta));
        applyPose(vrm, headTurn, elapsed, thinkingProgress, focusProgress);
        keyboard.update(focusProgress, readingMs, breathAt(elapsed));
        vrm.humanoid.update();
        if (vrm.lookAt) {
          // model은 시선 입력 90도를 실제 눈 회전 10도로 변환하도록 설정
          vrm.lookAt.yaw = eyes.x * 80;
          vrm.lookAt.pitch = eyes.y * 55;
          vrm.lookAt.update(delta);
        }
        updateFace?.(state.face, elapsed, delta, thinkingProgress);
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
      VRMUtils.deepDispose(scene);
      renderer?.dispose();
    };
  }, []);

  return (
    <main className='relative grid h-screen place-items-center bg-[radial-gradient(ellipse_at_50%_40%,#364947,#111618)]'>
      <canvas ref={canvas} className='absolute inset-0 size-full' aria-label='VRM Model' />
      {message ? (
        <p role='status' className='p-6 text-center'>
          {message}
        </p>
      ) : (
        // 표정 버튼 그룹 (임시 버튼, 추후 자동화)
        <div className='absolute bottom-4 flex max-w-[96%] flex-wrap items-center justify-center gap-2 rounded-2xl border border-white/10 bg-neutral-950/85 p-1.5 shadow-lg backdrop-blur-md max-[400px]:[&>button]:px-1.5'>
          <div
            role='group'
            aria-label='표정'
            className='flex flex-wrap justify-center gap-0.5 max-[680px]:w-full'
          >
            {faceOptions.map(({ name, label }) => (
              <Button
                key={name}
                size='sm'
                variant='ghost'
                aria-pressed={preview.expression === name}
                onClick={() => setPreview({ ...preview, expression: name })}
                className='rounded-xl px-3 text-neutral-300 aria-pressed:bg-primary/15 aria-pressed:text-primary'
              >
                {label}
              </Button>
            ))}
          </div>
          <Button
            size='sm'
            variant='secondary'
            aria-pressed={motion === 'thinking'}
            onClick={() => setMotion(motion === 'thinking' ? 'idle' : 'thinking')}
            className='rounded-xl px-3 aria-pressed:bg-primary/20 aria-pressed:text-primary'
          >
            <MessageCircleQuestionMark />
            고민하기
          </Button>
          <Button
            size='sm'
            variant='secondary'
            aria-pressed={motion === 'focus'}
            onClick={() => setMotion(motion === 'focus' ? 'idle' : 'focus')}
            className='rounded-xl px-3 aria-pressed:bg-primary/20 aria-pressed:text-primary'
          >
            <CodeXml />
            집중하기
          </Button>
          <Button
            size='sm'
            aria-pressed={preview.speaking}
            onClick={() => setPreview({ ...preview, speaking: !preview.speaking })}
            className='w-33 rounded-xl font-semibold'
          >
            {preview.speaking ? <Square className='size-3.5 fill-current' /> : <AudioLines />}
            {preview.speaking ? '말하기 중지' : '말하기 테스트'}
          </Button>
        </div>
      )}
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<VrmViewer />);
