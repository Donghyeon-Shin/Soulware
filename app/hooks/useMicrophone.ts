import { useCallback, useEffect, useState } from 'react';

export function useMicrophone() {
  const [requested, setRequested] = useState(false);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [error, setError] = useState('');

  const stop = useCallback((message = '') => {
    setRequested(false);
    setStream(null);
    setError(message);
  }, []);

  useEffect(() => {
    if (!requested) return;

    let cancelled = false;
    let mic: MediaStream | undefined;

    function release() {
      mic?.getTracks().forEach((track) => track.stop());
    }

    function fail(message: string) {
      if (!cancelled) stop(message);
    }

    async function open() {
      try {
        // 마이크 권한 요청
        mic = await navigator.mediaDevices.getUserMedia({ audio: true });
        // 권한을 기다리는 동안 취소하거나 화면을 닫은 경우에도 즉시 해제
        if (cancelled) return release();

        const [track] = mic.getAudioTracks();
        // 마이크 연결 상태 확인
        if (!track || track.readyState === 'ended') return fail('마이크를 찾을 수 없어요.');
        track.onended = () => fail('마이크 연결이 끊겼어요.');
        setStream(mic);
      } catch (cause) {
        // 마이크 권한 거절 처리
        if (cause instanceof DOMException && cause.name === 'NotAllowedError') {
          fail('Windows 설정에서 마이크 사용을 허용해 주세요.');
        } else if (cause instanceof DOMException && cause.name === 'NotFoundError') {
          fail('마이크를 찾을 수 없어요. 연결을 확인해 주세요.');
        } else {
          fail('마이크를 켤 수 없어요. 입력 장치 설정을 확인해 주세요.');
        }
      }
    }

    void open();
    return () => {
      cancelled = true;
      release();
    };
  }, [requested, stop]);

  // 마이크 연결 초기화
  function toggle() {
    if (requested) return stop();
    setError('');
    setRequested(true);
  }

  return { stream, pending: requested && !stream, error, toggle, stop };
}
