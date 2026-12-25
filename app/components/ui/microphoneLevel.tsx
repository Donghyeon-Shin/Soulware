import { useEffect, useState } from 'react';

const minDb = -60;

export default function MicrophoneLevel({ stream }: { stream: MediaStream }) {
  const [decibels, setDecibels] = useState(minDb);

  useEffect(() => {
    const context = new AudioContext();
    const source = context.createMediaStreamSource(stream);
    const analyser = context.createAnalyser();
    // 마이크 소리가 스피커로 나오지 않도록 분석기에만 연결
    source.connect(analyser);

    const samples = new Float32Array(analyser.fftSize);
    const timer = window.setInterval(() => {
      analyser.getFloatTimeDomainData(samples);

      // 파형 크기 계산
      let sum = 0;
      for (const sample of samples) sum += sample * sample;
      const rms = Math.sqrt(sum / samples.length);
      const db = 20 * Math.log10(rms);
      setDecibels(Math.max(minDb, Math.min(0, Math.round(db))));
    }, 50);

    return () => {
      window.clearInterval(timer);
      source.disconnect();
      void context.close();
    };
  }, [stream]);

  return (
    <label className='flex items-center gap-3'>
      입력 음량
      <meter
        min={minDb}
        max={0}
        value={decibels}
        className='h-3 w-32 appearance-none [&::-webkit-meter-bar]:border-0 [&::-webkit-meter-bar]:bg-none [&::-webkit-meter-bar]:bg-muted [&::-webkit-meter-optimum-value]:bg-none [&::-webkit-meter-optimum-value]:bg-primary'
      />
    </label>
  );
}
