import type { CaptureTarget } from '../../src/computerUse/capture';

// 캡처 API는 AbortSignal을 받지 않는다. 취소된 뒤 늦게 도착한 자원도 정리한다.
function waitForCapture<T>(signal: AbortSignal, pending: Promise<T>, discard: (value: T) => void) {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
    pending.then(
      (value) => {
        signal.removeEventListener('abort', abort);
        if (signal.aborted) discard(value);
        else resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', abort);
        reject(error);
      },
    );
  });
}

function stopTracks(stream: MediaStream) {
  for (const track of stream.getTracks()) track.stop();
}

// 전체 화면과 개별 창 모두 한 프레임만 복사
export async function captureFrame(
  target: CaptureTarget,
  canvas: HTMLCanvasElement,
  cancelled: AbortSignal,
) {
  const signal = AbortSignal.any([cancelled, AbortSignal.timeout(8000)]);
  signal.throwIfAborted();
  const capture = window.windowCapture;
  if (!capture) throw new DOMException('캡처를 사용할 수 없어요.', 'NotSupportedError');
  const id = await waitForCapture(signal, capture.select(target), (lateId) => {
    if (lateId) void capture.finish(lateId).catch(() => {});
  });
  if (!id) {
    throw new DOMException('선택한 화면을 찾을 수 없어요.', 'NotFoundError');
  }
  let stream: MediaStream | undefined;
  const stop = () => {
    if (stream) stopTracks(stream);
    stream = undefined;
  };
  let frame: ImageBitmap | undefined;
  try {
    signal.throwIfAborted();
    stream = await waitForCapture(
      signal,
      navigator.mediaDevices.getDisplayMedia({ video: true, audio: false }),
      stopTracks,
    );
    signal.addEventListener('abort', stop, { once: true });
    signal.throwIfAborted();
    const track = stream.getVideoTracks()[0];
    const reader = new ImageCapture(track);
    const grab = () => waitForCapture(signal, reader.grabFrame(), (late) => late.close());
    try {
      frame = await grab();
    } catch (error) {
      // 첫 프레임만 일시적으로 실패하면 이미 승인된 스트림에서 한 번 더 읽는다.
      if (
        !(error instanceof DOMException && error.name === 'UnknownError') ||
        track.readyState !== 'live'
      )
        throw error;
      await new Promise((resolve) => setTimeout(resolve, 50));
      signal.throwIfAborted();
      frame = await grab();
    }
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
