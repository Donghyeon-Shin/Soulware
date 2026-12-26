import type { CaptureWindow } from '../../src/computerUse/capture';

// Window Capture 기능
export async function captureWindow(
  target: CaptureWindow,
  canvas: HTMLCanvasElement,
  cancelled: AbortSignal,
) {
  const signal = AbortSignal.any([cancelled, AbortSignal.timeout(8000)]);
  signal.throwIfAborted();
  if (!(await window.windowCapture?.select(target))) {
    throw new DOMException('선택한 창을 찾을 수 없어요.', 'NotFoundError');
  }
  signal.throwIfAborted();
  const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
  const stop = () => stream.getTracks().forEach((track) => track.stop());
  signal.addEventListener('abort', stop, { once: true });
  let frame: ImageBitmap | undefined;
  try {
    signal.throwIfAborted();
    frame = await new ImageCapture(stream.getVideoTracks()[0]).grabFrame();
    signal.throwIfAborted();
    const context = canvas.getContext('2d');
    if (!context || !frame.width || !frame.height) throw new Error('빈 화면이에요.');
    canvas.width = frame.width;
    canvas.height = frame.height;
    context.drawImage(frame, 0, 0);
  } finally {
    frame?.close();
    signal.removeEventListener('abort', stop);
    stop();
  }
}
