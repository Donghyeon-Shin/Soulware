import type { CaptureTarget } from '../../src/computerUse/capture';

// 전체 화면과 개별 창 모두 한 프레임만 복사
export async function captureFrame(
  target: CaptureTarget,
  canvas: HTMLCanvasElement,
  cancelled: AbortSignal,
) {
  const signal = AbortSignal.any([cancelled, AbortSignal.timeout(8000)]);
  signal.throwIfAborted();
  const capture = window.windowCapture;
  const id = await capture?.select(target);
  if (!capture || !id) {
    throw new DOMException('선택한 화면을 찾을 수 없어요.', 'NotFoundError');
  }
  let stream: MediaStream | undefined;
  const stop = () => stream?.getTracks().forEach((track) => track.stop());
  let frame: ImageBitmap | undefined;
  try {
    signal.throwIfAborted();
    stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
    signal.addEventListener('abort', stop, { once: true });
    signal.throwIfAborted();
    frame = await new ImageCapture(stream.getVideoTracks()[0]).grabFrame();
    signal.throwIfAborted();
    const context = canvas.getContext('2d');
    if (!context || !frame.width || !frame.height) throw new Error('빈 화면이에요.');
    canvas.width = frame.width;
    canvas.height = frame.height;
    context.drawImage(frame, 0, 0);
    return id;
  } finally {
    frame?.close();
    signal.removeEventListener('abort', stop);
    stop();
    await capture.finish(id);
  }
}
