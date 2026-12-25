import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { VRMLoaderPlugin, VRMUtils, type VRM } from '@pixiv/three-vrm';
import { AudioLines, CodeXml, MessageCircleQuestionMark, Pointer, Square } from 'lucide-react';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { Button } from '~/components/ui/button';
import { faceOptions, separateMouthShapes } from '~/lib/vrm/face';
import { createPoseController, type PoseState } from '~/lib/vrm/pose';
import '../app.css';

function VrmViewer() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [message, setMessage] = useState('모델을 불러오고 있어요.');
  const [preview, setPreview] = useState<PoseState>({
    pose: 'idle',
    expression: 'neutral',
    speaking: false,
  });
  const readPreview = useEffectEvent(() => preview);

  // 자세 토글
  function togglePose(pose: PoseState['pose']) {
    setPreview({ ...preview, pose: preview.pose === pose ? 'idle' : pose });
  }

  useEffect(() => {
    if (preview.pose !== 'pointing') return;
    window.vrmCursor.setRingTarget(preview.target ?? 'cursor');
    return () => window.vrmCursor.setRingTarget(null);
  }, [preview.pose, preview.target]);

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
      // 얼굴의 수백 개 셰이프키를 VRM 표정 단위로 합쳐 GPU 사용량을 줄임
      VRMUtils.combineMorphs(vrm);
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

      // 자세 생성
      const pose = createPoseController(vrm);
      const { keyboard } = pose;
      scene.add(keyboard.mesh);

      // 정면을 볼 때의 눈높이를 기준으로 커서 방향을 계산
      const eyeY = vrm.humanoid.getRawBoneNode('leftEye')?.getWorldPosition(new THREE.Vector3()).y;
      let eyeLevel = 0.5;

      const camera = new THREE.OrthographicCamera();
      camera.position.set(center.x, bounds.max.y, center.z + 3);
      let aspect = 1;
      let idleHeight = 0;
      let focusHeight = 0;
      let pointingHeight = 0;

      function render() {
        const zoom = THREE.MathUtils.smoothstep(pose.focusProgress, 0, 1);
        const portraitHeight = THREE.MathUtils.lerp(
          THREE.MathUtils.lerp(idleHeight, focusHeight, zoom),
          pointingHeight,
          THREE.MathUtils.smoothstep(pose.pointingProgress, 0, 1),
        );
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
        // 키보드 아래로 나온 팔꿈치까지 버튼에 가리지 않도록 여유를 두도록 설정
        const controlsHeight = width < 360 ? 150 : width < 800 ? 110 : 72;
        const available = Math.max(0.5, 0.96 - controlsHeight / height);
        const elbowMargin = 0.015;
        focusHeight = Math.max(
          idleHeight,
          (bounds.max.y - keyboard.bottom + elbowMargin) / available,
          keyboard.width / aspect,
        );
        // 양옆으로 뻗은 검지와 아래로 내린 손까지 화면에 담는다.
        pointingHeight = Math.max(idleHeight, 0.62 / available, 0.76 / aspect);
        view.setSize(width, height, false);
        render();
      }

      const start = performance.now();
      let lastFrame = start;
      function animate(now: number) {
        frame = requestAnimationFrame(animate);
        if (now - lastFrame < 1000 / 30) return;
        const delta = Math.min((now - lastFrame) / 1000, 0.1);
        lastFrame = now;

        pose.update(readPreview(), {
          elapsedMs: now - start,
          delta,
          cursor: window.vrmCursor.getPosition(),
          eyeLevel,
          camera,
        });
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
        <div className='absolute bottom-4 flex max-w-[96%] flex-wrap items-center justify-center gap-2 rounded-2xl border border-white/10 bg-neutral-950/85 p-1.5 shadow-lg backdrop-blur-md max-[500px]:[&_svg]:hidden max-[500px]:[&>button]:px-1.5'>
          <div
            role='group'
            aria-label='표정'
            className='flex flex-wrap justify-center gap-0.5 max-[800px]:w-full'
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
            aria-pressed={preview.pose === 'thinking'}
            onClick={() => togglePose('thinking')}
            className='rounded-xl px-3 aria-pressed:bg-primary/20 aria-pressed:text-primary'
          >
            <MessageCircleQuestionMark />
            고민하기
          </Button>
          <Button
            size='sm'
            variant='secondary'
            aria-pressed={preview.pose === 'focus'}
            onClick={() => togglePose('focus')}
            className='rounded-xl px-3 aria-pressed:bg-primary/20 aria-pressed:text-primary'
          >
            <CodeXml />
            집중하기
          </Button>
          <Button
            size='sm'
            variant='secondary'
            aria-pressed={preview.pose === 'pointing'}
            onClick={() => togglePose('pointing')}
            className='rounded-xl px-3 aria-pressed:bg-primary/20 aria-pressed:text-primary'
          >
            <Pointer />
            가리키기
          </Button>
          <Button
            size='sm'
            aria-pressed={preview.speaking}
            onClick={() => setPreview({ ...preview, speaking: !preview.speaking })}
            className='w-33 rounded-xl font-semibold max-[500px]:w-auto'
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
