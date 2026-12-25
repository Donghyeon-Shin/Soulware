import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { VRMLoaderPlugin, VRMUtils, type VRM } from '@pixiv/three-vrm';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import '../app.css';

// 기본 자세
function applyIdlePose(vrm: VRM) {
  const bones = vrm.humanoid.normalizedHumanBones;
  const shoulder = THREE.MathUtils.degToRad(6);
  const upperArm = THREE.MathUtils.degToRad(68);
  const elbow = THREE.MathUtils.degToRad(12);
  const wrist = THREE.MathUtils.degToRad(16);

  // 어깨를 살짝 내리고 팔꿈치는 몸 앞쪽으로 굽힘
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
function startBlinking(vrm: VRM, render: () => void) {
  const expressions = vrm.expressionManager;
  if (!expressions?.getExpression('blink')) return;

  const closeMs = 90;
  const openAt = closeMs + 40;
  const endMs = openAt + 150;
  let timer = 0;
  let frame = 0;

  function scheduleBlink() {
    // 2.5초 ~ 5.5초 랜덤 대기
    timer = window.setTimeout(blink, THREE.MathUtils.randInt(2500, 5500));
  }

  const blink = () => {
    const start = performance.now();
    const animate = (now: number) => {
      // 눈을 빠르게 감고 잠시 멈춘 뒤 조금 더 천천히 뜨는 애니메이션
      const elapsed = now - start;
      const weight =
        elapsed < closeMs
          ? THREE.MathUtils.smoothstep(elapsed, 0, closeMs)
          : 1 - THREE.MathUtils.smoothstep(elapsed, openAt, endMs);
      expressions.setValue('blink', weight);
      expressions.update();
      render();

      if (elapsed < endMs) frame = requestAnimationFrame(animate);
      else scheduleBlink();
    };
    frame = requestAnimationFrame(animate);
  };

  scheduleBlink();
  return () => {
    window.clearTimeout(timer); // 타이머 초기화
    cancelAnimationFrame(frame); // 애니메이션 취소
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
    let stopBlinking: (() => void) | undefined;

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
      applyIdlePose(vrm);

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
        camera.bottom = camera.top - portraitHeight;
        camera.right = (portraitHeight * aspect) / 2;
        camera.left = -camera.right;
        camera.updateProjectionMatrix();
        view.setSize(width, height, false);
        render();
      }

      resize();
      observer = new ResizeObserver(resize);
      observer.observe(surface);
      stopBlinking = startBlinking(vrm, render);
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
      stopBlinking?.();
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
