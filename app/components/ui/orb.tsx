import { useEffect, useRef } from 'react';

export default function Orb() {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (canvas.current) return animateOrb(canvas.current);
  }, []);

  return (
    <canvas id='orb' ref={canvas} className='size-full min-h-0 self-center' aria-hidden='true' />
  );
}

function animateOrb(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext('2d')!;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const tau = 2 * Math.PI;
  let last = 0;
  let time = 0;

  const resize = new ResizeObserver(() => {
    const scale = Math.min(devicePixelRatio, 2);
    canvas.width = canvas.clientWidth * scale;
    canvas.height = canvas.clientHeight * scale;
  });
  resize.observe(canvas);

  function draw(now: number) {
    frame = requestAnimationFrame(draw);
    if (now - last < 65) return;
    if (!reduced.matches) time += Math.min(now - last, 100) * 0.00035;
    last = now;

    const { width, height } = canvas;
    const radius = Math.min(height * 0.39, width * 0.31);
    if (!radius) return;
    ctx.setTransform(radius, 0, 0, radius, width / 2, height / 2);
    ctx.clearRect(-width, -height, width * 2, height * 2);
    const glow = ctx.createRadialGradient(0, 0, 0.2, 0, 0, 1.26);
    glow.addColorStop(0, '#10182d');
    glow.addColorStop(0.68, '#28609c66');
    glow.addColorStop(1, '#356da000');
    ctx.fillStyle = glow;
    ctx.fillRect(-1.3, -1.3, 2.6, 2.6);
    const ink = ctx.createLinearGradient(-0.45, -0.9, 0.5, 0.85);
    ink.addColorStop(0, '#81ffcb');
    ink.addColorStop(0.4, '#51dbff');
    ink.addColorStop(0.75, '#6485ff');
    ink.addColorStop(1, '#b392ff');
    ctx.strokeStyle = ink;
    ctx.fillStyle = ink;
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineWidth = 0.0065;
    const pulse = 0.035 * Math.sin(time * 3);
    for (let i = 0; i < 54; i++) {
      const a = (i * tau) / 54;
      ctx.beginPath();
      for (let j = 0; j <= 144; j++) {
        const b = (j * tau) / 144;
        const r = 0.76 + 0.18 * Math.sin(3 * b + time + a) + 0.07 * Math.cos(2 * b - time * 2);
        const x = r * Math.cos(b);
        const y =
          r * Math.sin(b) * (0.83 + pulse + 0.19 * Math.cos(a)) + 0.19 * Math.sin(a + time + 2 * b);
        ctx.lineTo(x, y);
      }
      ctx.globalAlpha = 0.28 + 0.15 * Math.cos(a + time);
      ctx.stroke();
    }
    for (let i = 0; i < 220; i++) {
      const angle = i * 2.4 + time * 0.16;
      const r = 0.96 + 0.4 * Math.sin(i * 37 + time * 0.25);
      ctx.globalAlpha = 0.35 + 0.33 * Math.sin(i + time);
      ctx.fillRect(r * Math.cos(angle), r * Math.sin(angle), 0.011, 0.011);
    }
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
  }
  let frame = requestAnimationFrame(draw);
  return () => {
    cancelAnimationFrame(frame);
    resize.disconnect();
  };
}
