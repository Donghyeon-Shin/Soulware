// 짧게 올라가는 두 음에 작은 배음을 섞어 부드럽게 울리게 구현
export async function playApprovalSound() {
  const context = new AudioContext();
  try {
    await context.resume();
    const start = context.currentTime + 0.015;
    for (const [offset, frequency] of [
      [0, 698.46],
      [0.12, 932.33],
    ]) {
      const at = start + offset;
      for (const [ratio, volume, duration] of [
        [1, 0.105, 0.58],
        [2.01, 0.018, 0.23],
      ]) {
        const tone = context.createOscillator();
        const gain = context.createGain();
        tone.frequency.value = frequency * ratio;
        gain.gain.setValueAtTime(0, at);
        gain.gain.linearRampToValueAtTime(volume, at + 0.009);
        gain.gain.exponentialRampToValueAtTime(0.0001, at + duration);
        tone.connect(gain).connect(context.destination);
        tone.start(at);
        tone.stop(at + duration);
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 850));
  } finally {
    await context.close();
  }
}
