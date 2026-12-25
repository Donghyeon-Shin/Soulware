import { createVowelQueue } from './vrm/lipSync';

// WebRTC 수신 트랙은 기존 오디오 요소로 재생하고, 같은 스트림의 파형만 읽는다.
export function playResponse(track: MediaStreamTrack, onError: () => void) {
  const stream = new MediaStream([track]);
  const audio = new Audio();
  audio.srcObject = stream;
  const context = new AudioContext();
  const source = context.createMediaStreamSource(stream);
  const analyser = context.createAnalyser();
  analyser.fftSize = 1024;
  source.connect(analyser);
  const samples = new Float32Array(analyser.fftSize);
  const vowels = createVowelQueue();
  let previousLevel = 0;
  let olderLevel = 0;
  let silent = false;

  const timer = window.setInterval(() => {
    analyser.getFloatTimeDomainData(samples);
    let sum = 0;
    for (const sample of samples) sum += sample * sample;
    const rms = Math.sqrt(sum / samples.length);
    // 작은 목소리에도 입을 조금 더 벌리되, 큰 소리의 최대치는 유지한다.
    const level = Math.min(1, (Math.max(0, rms - 0.008) / 0.14) ** 0.4); // 소리 레벨 계산
    // 소리가 커지면 바로 열고, 음절 사이 짧은 틈에는 직전 40ms의 움직임을 남긴다.
    const volume = Math.max(level, previousLevel * 0.85, olderLevel * 0.7); // 소리 볼륨 계산
    olderLevel = previousLevel;
    previousLevel = level;
    const vowel = vowels.current(Date.now()); // 현재 음절 계산
    if (silent && volume === 0) return;
    silent = volume === 0;
    window.liveSession.setMouth({ vowel, volume }); // vovel(입 모양), volume(소리 크기)
  }, 20);

  function stop() {
    if (!audio.srcObject) return;
    window.clearInterval(timer);
    track.onended = null;
    audio.pause();
    audio.srcObject = null;
    source.disconnect();
    void context.close();
    window.liveSession.setMouth(null);
  }

  track.onended = stop;
  void audio.play().catch(() => {
    if (audio.srcObject) onError();
  });
  return { addTranscript: vowels.add, stop };
}
