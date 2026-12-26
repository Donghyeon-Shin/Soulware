import { useEffect, useRef, useState } from 'react';
import { AppWindow, Camera, Monitor, RefreshCw, X, ZoomIn, ZoomOut } from 'lucide-react';
import { Button } from '~/components/ui/button';
import ScreenAnalysisPanel from './screenAnalysis';
import { ActionMarkers } from './screenActions';
import { captureFrame } from '~/lib/capture';
import type { ScreenAnalysis } from '../../../src/computerUse/analyze';
import type { CaptureTarget, CaptureWindow, ScreenFrame } from '../../../src/computerUse/capture';

type CapturePreviewProps = {
  mode: 'screen' | 'window';
  onClose: () => void;
  onEvent: (message: string) => void;
};

export default function CapturePreview({ mode, onClose, onEvent }: CapturePreviewProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const capture = useRef<AbortController | null>(null);
  const [windows, setWindows] = useState<CaptureWindow[]>([]);
  const [target, setTarget] = useState<CaptureTarget | undefined>(
    mode === 'screen' ? 'screen' : undefined,
  );
  const [zoom, setZoom] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [size, setSize] = useState<{ id: number; width: number; height: number }>();
  const [result, setResult] = useState<ScreenAnalysis>();
  const screen = target === 'screen';
  const name = screen ? '전체 화면' : target?.name;

  // Computer Use 입력 후 결과 확인을 위한 자동 캡처
  function showAfterInput(frame: ScreenFrame | null, message: string) {
    const image = canvas.current;
    if (!image || !dialog.current?.open) return false;
    setResult(undefined);
    const context = image.getContext('2d');
    if (!frame || !context) {
      image.width = 0;
      setSize(undefined);
      setError(`${message} 화면을 갱신하지 못했어요. 화면만 다시 캡처해 주세요.`);
      onEvent('입력 후 자동 캡처 중단');
      return false;
    }
    const { id, width, height, rgba } = frame;
    image.width = width;
    image.height = height;
    context.putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0);
    setSize({ id, width, height });
    onEvent(`입력 후 자동 캡처 완료 (${width} × ${height})`);
    return true;
  }

  async function refresh() {
    setSize(undefined);
    setResult(undefined);
    setTarget(undefined);
    if (canvas.current) canvas.current.width = 0;
    setBusy('열려 있는 창을 찾고 있어요.');
    setError('');
    try {
      setWindows(await window.windowCapture!.list());
    } catch {
      setWindows([]);
      setError('창 목록을 불러오지 못했어요.');
    } finally {
      setBusy('');
    }
  }

  useEffect(() => {
    dialog.current?.showModal();
    if (mode === 'screen') void take('screen');
    else void refresh();
    function closeWhenHidden() {
      if (document.hidden) dialog.current?.close();
    }
    document.addEventListener('visibilitychange', closeWhenHidden);
    return () => {
      capture.current?.abort();
      document.removeEventListener('visibilitychange', closeWhenHidden);
    };
  }, []);

  async function take(next: CaptureTarget) {
    const image = canvas.current;
    if (!image || busy) return;
    const controller = new AbortController();
    capture.current = controller;
    setSize(undefined);
    setResult(undefined);
    setTarget(next);
    setBusy(next === 'screen' ? '전체 화면을 캡처하고 있어요.' : '선택한 창을 캡처하고 있어요.');
    setError('');
    setZoom(false);
    try {
      const id = await captureFrame(next, image, controller.signal);
      if (controller.signal.aborted) return;
      setSize({ id, width: image.width, height: image.height });
      onEvent(
        `${next === 'screen' ? '전체 화면' : '개별 창'} 캡처 · 미리보기 완료 (${image.width} × ${image.height})`,
      );
    } catch (reason) {
      if (controller.signal.aborted) return;
      image.width = 0;
      const errorName = reason instanceof DOMException ? reason.name : '';
      if (errorName === 'TimeoutError') {
        setError('8초 안에 화면을 받지 못했어요. 다시 캡처해 주세요.');
        return;
      }
      if (next === 'screen') {
        if (errorName === 'NotFoundError') setError('마우스가 있는 모니터를 찾지 못했어요.');
        else if (errorName === 'NotAllowedError') setError('화면 캡처 권한을 받지 못했어요.');
        else setError('모니터에서 화면을 읽지 못했어요. 다시 캡처하거나 개별 창을 선택해 주세요.');
        return;
      }
      setTarget(undefined);
      setError(
        errorName === 'NotFoundError'
          ? '창이 닫혔거나 제목이 바뀌었어요. 목록을 새로고침해 주세요.'
          : '캡처하지 못했어요. 창이 최소화되어 있거나 캡처가 제한된 창일 수 있어요.',
      );
    } finally {
      setBusy('');
    }
  }

  return (
    <dialog
      ref={dialog}
      onClose={onClose}
      closedby='any'
      aria-labelledby='capture-title'
      className='m-auto w-[calc(100%-2rem)] overflow-hidden rounded-2xl border border-border bg-card text-card-foreground shadow-2xl backdrop:bg-black/65'
    >
      <div className='flex max-h-[92vh] flex-col'>
        <header className='flex items-center gap-2.5 border-b border-border py-3 pr-3 pl-5'>
          <Camera className='text-primary' />
          <h2 id='capture-title' className='mr-auto text-base font-semibold'>
            {target ? '캡처 미리보기' : '캡처할 창 선택'}
          </h2>
          <Button
            variant='outline'
            size='sm'
            disabled={!!busy}
            onClick={() => (screen ? refresh() : take('screen'))}
          >
            {screen ? <AppWindow /> : <Monitor />}
            {screen ? '개별 창' : '전체 화면'}
          </Button>
          <Button
            variant='ghost'
            size='icon-sm'
            disabled={!!busy}
            aria-label={target ? '다시 캡처' : '창 목록 새로고침'}
            title={target ? '다시 캡처' : '창 목록 새로고침'}
            onClick={() => (target ? take(target) : refresh())}
          >
            <RefreshCw className={busy ? 'animate-spin' : ''} />
          </Button>
          <Button
            variant='ghost'
            size='icon-sm'
            aria-label='캡처 닫기'
            onClick={() => dialog.current?.close()}
          >
            <X />
          </Button>
        </header>
        <div className={size ? 'flex min-h-0 flex-col gap-2 px-4 py-2' : 'entries space-y-3 px-4'}>
          {busy && (
            <p role='status' className='py-5 text-center text-muted-foreground'>
              {busy}
            </p>
          )}
          {error && (
            <p role='alert' className='text-destructive'>
              {error}
            </p>
          )}
          {!busy && !target && (
            <div className='space-y-1'>
              {!windows.length && !error && (
                <p className='py-5 text-center'>캡처할 수 있는 창이 없어요.</p>
              )}
              {windows.map((item) => (
                <button
                  key={item.id}
                  title={item.name}
                  onClick={() => take(item)}
                  className='group flex w-full gap-3 rounded-lg border border-transparent px-3 py-3 text-left text-foreground hover:border-primary/25 hover:bg-primary/5'
                >
                  <AppWindow className='shrink-0 text-primary' />
                  <span className='min-w-0 flex-1 truncate'>{item.name}</span>
                  <span className='text-xs text-muted-foreground group-hover:text-primary'>
                    캡처
                  </span>
                </button>
              ))}
            </div>
          )}
          <div
            hidden={!size}
            className='max-h-[50vh] overflow-auto rounded-lg border border-border bg-background'
          >
            <div
              className='relative mx-auto'
              style={
                size && {
                  width: zoom
                    ? size.width
                    : `min(100%, ${size.width}px, ${(48 * size.width) / size.height}vh)`,
                }
              }
            >
              <canvas ref={canvas} aria-label='캡처 이미지' className='block h-auto w-full' />
              {size && result && 'actions' in result && (
                <ActionMarkers actions={result.actions} {...size} />
              )}
            </div>
          </div>
          {size && (
            <div className='flex shrink-0 items-center gap-2'>
              <div className='min-w-0 flex-1'>
                <p title={name} className='truncate text-foreground'>
                  {name}
                </p>
                <p className='mt-1 text-xs text-muted-foreground'>
                  {size.width} × {size.height} px
                </p>
              </div>
              <Button size='sm' variant='outline' onClick={() => setZoom(!zoom)}>
                {zoom ? <ZoomOut /> : <ZoomIn />} {zoom ? '창에 맞춤' : '원본 크기'}
              </Button>
              {!screen && (
                <Button size='sm' onClick={refresh}>
                  다른 창
                </Button>
              )}
            </div>
          )}
        </div>
        {size ? (
          <ScreenAnalysisPanel
            captureId={size.id}
            canvas={canvas}
            result={result}
            setResult={setResult}
            onRecapture={showAfterInput}
          />
        ) : (
          <p className='border-t border-border px-5 py-3 text-xs text-muted-foreground'>
            {screen ? '마우스가 있는 모니터 한 대를' : '선택한 창만'} 한 번 캡처해요. 캡처만 하면
            외부로 전송하지 않아요.
          </p>
        )}
      </div>
    </dialog>
  );
}
