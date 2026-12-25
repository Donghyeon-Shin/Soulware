import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { VRMLoaderPlugin, VRMUtils, type VRM } from '@pixiv/three-vrm';
import { AudioLines, CodeXml, MessageCircleQuestionMark, Pointer, Square } from 'lucide-react';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import AvatarControls from '~/components/layout/avatarControls';
import { Button } from '~/components/ui/button';
import { cn } from '~/lib/utils';
import { faceOptions } from '~/lib/vrm/expression';
import { separateMouthShapes } from '~/lib/vrm/face';
import { createPoseController, type PoseState } from '~/lib/vrm/pose';
import '../app.css';

const desktop = new URLSearchParams(window.location.search).has('desktop');

function VrmViewer() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState<Electron.Size & { percent: number }>();
  const [message, setMessage] = useState(desktop ? '' : '모델을 불러오고 있어요.');
  const [preview, setPreview] = useState<PoseState>({
    pose: 'idle',
    expression: 'neutral',
    speaking: false,
  });
  const readPreview = useEffectEvent(() => preview);

  useEffect(() => {
    if (desktop) window.vrmWindow.scale('current').then(setSize);
  }, []);

  async function resizeAvatar(action: 'larger' | 'smaller' | 'reset') {
    setSize(await window.vrmWindow.scale(action));
  }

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
    const container = surface.parentElement!;
    const scene = new THREE.Scene();
    let disposed = false;
    let renderer: THREE.WebGLRenderer | undefined;
    let observer: ResizeObserver | undefined;
    let avatar: VRM | undefined;
    let frame = 0;
    let zoomFrame = 0;
    let timer = 0;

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
      // 메시별로 쓰지 않는 정점을 빼고, 같은 뼈의 변환은 한 번만 계산
      VRMUtils.removeUnnecessaryVertices(vrm.scene);
      VRMUtils.combineSkeletons(vrm.scene);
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

      let visibleWidth = 0;

      function resize() {
        const { clientWidth: width, clientHeight: height } = container;
        if (!width || !height) return;
        if (desktop && width === visibleWidth && !zoomFrame) return;
        aspect = width / height;
        idleHeight = THREE.MathUtils.clamp(
          gestureWidth / aspect,
          modelHeight * 0.28,
          modelHeight * 0.4,
        );
        // 키보드 아래로 나온 팔꿈치까지 버튼에 가리지 않도록 여유를 두도록 설정
        const controlsHeight = desktop ? 0 : width < 360 ? 150 : width < 800 ? 110 : 72;
        const available = Math.max(0.5, 0.96 - controlsHeight / height);
        const elbowMargin = 0.015;
        focusHeight = Math.max(
          idleHeight,
          (bounds.max.y - keyboard.bottom + elbowMargin) / available,
          keyboard.width / aspect,
        );
        // 양옆으로 뻗은 검지와 아래로 내린 손까지 화면에 담는다.
        pointingHeight = Math.max(idleHeight, 0.62 / available, 0.76 / aspect);
        if (desktop && visibleWidth) return zoomTo(width, height);
        visibleWidth = width;
        view.setSize(width, height);
        render();
      }

      function zoomTo(width: number, height: number) {
        // 연달아 확대해도 캔버스를 매번 다시 만들지 않도록 전환 동안만 창 전체를 쓴다.
        const continuing = zoomFrame !== 0;
        cancelAnimationFrame(zoomFrame);
        if (width > surface.clientWidth) view.setSize(window.innerWidth, window.innerHeight);
        const { clientWidth: canvasWidth, clientHeight: canvasHeight } = surface;
        const from = visibleWidth;
        const start = performance.now();

        function zoom(now: number) {
          const t = THREE.MathUtils.clamp((now - start) / 240, 0, 1);
          if (t === 1) {
            zoomFrame = 0;
            visibleWidth = width;
            if (canvasWidth !== width || canvasHeight !== height) view.setSize(width, height);
            render();
            return;
          }

          // 연타할 때는 현재 크기에서 바로 이어가고, 마지막에만 감속한다.
          const progress = continuing ? t * (2 - t) : THREE.MathUtils.smoothstep(t, 0, 1);
          visibleWidth = THREE.MathUtils.lerp(from, width, progress);
          const visibleHeight = visibleWidth / aspect;
          // 왼쪽 아래를 고정하고 카메라에서 소수점 단위까지 확대한다.
          camera.setViewOffset(
            visibleWidth,
            visibleHeight,
            0,
            visibleHeight - canvasHeight,
            canvasWidth,
            canvasHeight,
          );
          render();
          camera.clearViewOffset();
          zoomFrame = requestAnimationFrame(zoom);
        }
        zoom(start);
      }

      const start = performance.now();
      let lastFrame = start;
      let nextFrame = start;
      let lastActive = start;
      let lastCursor = window.vrmCursor.getPosition();
      let lastPreview = readPreview();

      function requestFrame() {
        frame = requestAnimationFrame(animate);
      }

      function animate(now: number) {
        // 화면 주사율에 따른 1ms 미만의 오차로 한 프레임을 건너뛰지 않도록 설정
        if (now + 0.5 < nextFrame) return requestFrame();

        const state = readPreview();
        const mouth = desktop ? window.vrmWindow.getMouth() : undefined;
        const expression = desktop ? window.vrmWindow.getExpression() : state.expression;
        const cursor = window.vrmCursor.getPosition();
        const moved = cursor?.x !== lastCursor?.x || cursor?.y !== lastCursor?.y;
        const reacting = !!mouth || expression !== state.expression;
        if (moved || state !== lastPreview || state.pose !== 'idle' || state.speaking || reacting) {
          lastActive = now;
        }
        lastCursor = cursor;
        lastPreview = state;

        // 2초간 가만히 있으면 15FPS로 낮추고, 창을 다시 열면 밀린 프레임은 건너뛰도록 설정
        const fps = now - lastActive > 2000 ? 15 : 30;
        nextFrame += 1000 / fps;
        if (nextFrame <= now) nextFrame = now + 1000 / fps;
        const delta = Math.min((now - lastFrame) / 1000, 0.1);
        lastFrame = now;

        pose.update(desktop ? { ...state, expression, speaking: !!mouth, mouth } : state, {
          elapsedMs: now - start,
          delta,
          cursor,
          eyeLevel,
          camera,
        });
        // 확대·축소 중에는 zoom이 화면 주사율에 맞춰 그린다. 물리 계산 주기는 유지한다.
        if (!zoomFrame) render();
        // 고주사율 화면에서도 다음 프레임 직전까지는 쉬고, 마지막 10ms만 화면 갱신에 맞춘다.
        timer = window.setTimeout(requestFrame, nextFrame - performance.now() - 10);
      }

      resize();
      observer = new ResizeObserver(resize);
      observer.observe(container);
      requestFrame();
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
      window.clearTimeout(timer);
      cancelAnimationFrame(frame);
      cancelAnimationFrame(zoomFrame);
      observer?.disconnect();
      VRMUtils.deepDispose(scene);
      renderer?.dispose();
    };
  }, []);

  return (
    <main
      className={cn(
        'grid place-items-center',
        desktop ? 'absolute bottom-0 left-0' : 'relative h-screen',
        !desktop && 'bg-[radial-gradient(ellipse_at_50%_40%,#364947,#111618)]',
      )}
      style={size && { width: size.width, height: size.height }}
    >
      <canvas ref={canvas} className='absolute bottom-0 left-0' aria-label='VRM Model' />
      {desktop && size && <AvatarControls percent={size.percent} onResize={resizeAvatar} />}
      {message && (
        <p role='status' className='relative rounded-xl bg-neutral-950/85 p-4 text-center'>
          {message}
        </p>
      )}
      {!desktop && !message && (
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
