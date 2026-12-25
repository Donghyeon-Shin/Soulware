import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

const { degToRad, smoothstep } = THREE.MathUtils;

export type KeyContact = {
  side: 'left' | 'right';
  position: THREE.Vector3;
  contactMs: number;
};

function createKeyGlint(keyboard: THREE.Mesh, tilt: number) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  ctx.translate(64, 64);
  const light = ctx.createRadialGradient(0, 0, 0, 0, 0, 64);
  light.addColorStop(0, '#ffffff');
  light.addColorStop(0.13, '#d5ffff');
  light.addColorStop(0.33, '#6acdd5dc');
  light.addColorStop(0.68, '#9ac1e462');
  light.addColorStop(1, '#cdb5ed00');
  ctx.fillStyle = light;
  ctx.fillRect(-64, -64, 128, 128);
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.moveTo(0, -44);
  for (let i = 0; i < 4; i++) {
    ctx.bezierCurveTo(1, -7, 7, -1, 44, 0);
    ctx.rotate(Math.PI / 2);
  }
  ctx.fill();

  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  const surface = { transparent: true, depthWrite: false };
  const glint = new THREE.Mesh(
    new THREE.PlaneGeometry(),
    new THREE.MeshBasicMaterial({ ...surface, map }),
  );
  const ripple = new THREE.Mesh(
    new THREE.RingGeometry(0.94, 1, 64),
    new THREE.MeshBasicMaterial({ ...surface, color: '#f8ffff' }),
  );
  const spot = new THREE.Group();
  spot.add(glint, ripple);
  spot.renderOrder = 1;
  keyboard.add(spot);

  let started = -Infinity;
  return (timeMs: number, progress: number, contact?: KeyContact) => {
    if (progress < 0.9) started = -Infinity;
    else if (contact && contact.contactMs !== started) {
      started = contact.contactMs;
      keyboard.worldToLocal(spot.position.copy(contact.position));
      spot.position.z = 0.006;
    }
    const age = (timeMs - started) / 240;
    spot.visible = age >= 0 && age < 1;
    if (!spot.visible) return;
    const fade = smoothstep(progress, 0.9, 1);
    const flash = 1 - smoothstep(age, 0.1, 0.74);
    const radius = 0.006 + 0.02 * (1 - (1 - age) ** 2);
    glint.scale.set(0.048, 0.033 / Math.sin(tilt), 1).multiplyScalar(0.55 + 0.45 * flash);
    glint.material.opacity = flash * fade;
    ripple.scale.set(radius, radius * 1.2, 1);
    ripple.material.opacity = (1 - age) * fade;
  };
}

const finishes = {
  graphite: { glass: '#373640', shade: '#252632', light: '#53515e', key: '#aca4a5' },
  milk: { glass: '#eee2de', shade: '#c6d9df', light: '#f8f3ef', key: '#fffcf7' },
};

// 기울어진 뒷판을 정면에서 본 비율로 테두리를 그림
function createBackplate(
  width: number,
  depth: number,
  tilt: number,
  finish: keyof typeof finishes,
) {
  const color = finishes[finish];
  const w = width * 1000;
  const h = depth * Math.sin(tilt) * 1000;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * 3);
  canvas.height = Math.round(h * 3);
  const ctx = canvas.getContext('2d')!;
  ctx.scale(canvas.width / w, canvas.height / h);

  const pearl = ctx.createLinearGradient(0, 0, w * 0.88, h * 2.8);
  pearl.addColorStop(0, color.shade);
  pearl.addColorStop(0.18, color.light);
  pearl.addColorStop(0.37, color.glass);
  pearl.addColorStop(0.6, color.shade);
  pearl.addColorStop(0.81, color.light);
  pearl.addColorStop(1, color.shade);
  ctx.fillStyle = pearl;
  ctx.fillRect(0, 0, w, h);

  // 유리 가장자리를 따라가는 안쪽 테두리와 얇은 금속 장식
  ctx.beginPath();
  ctx.moveTo(13, 5);
  ctx.lineTo(w - 13, 5);
  ctx.quadraticCurveTo(w - 7, 5, w - 11, 13);
  ctx.lineTo(w - 24, h - 13);
  ctx.quadraticCurveTo(w - 27, h - 5, w - 42, h - 5);
  ctx.lineTo(42, h - 5);
  ctx.quadraticCurveTo(27, h - 5, 24, h - 13);
  ctx.lineTo(11, 13);
  ctx.quadraticCurveTo(7, 5, 13, 5);
  ctx.strokeStyle = '#fffdfcd0';
  ctx.stroke();
  const gold = ctx.createLinearGradient(0, 0, w, 0);
  gold.addColorStop(0, '#b78b58');
  gold.addColorStop(0.21, '#fff1c9');
  gold.addColorStop(0.52, '#986031');
  gold.addColorStop(0.79, '#ffe6ae');
  gold.addColorStop(1, '#a27451');
  ctx.fillStyle = gold;
  ctx.fillRect(0, 0, w, 1.5);
  ctx.beginPath();
  ctx.moveTo(23, h - 11);
  ctx.quadraticCurveTo(26, h - 4, 44, h - 4);
  ctx.lineTo(w - 44, h - 4);
  ctx.quadraticCurveTo(w - 26, h - 4, w - 23, h - 11);
  ctx.strokeStyle = gold;
  ctx.lineWidth = 1.3;
  ctx.stroke();

  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.repeat.set(1 / width, 1 / depth);
  return map;
}

// 키보드 생성
export function createKeyboard(finish: keyof typeof finishes = 'milk') {
  const width = 0.418;
  const depth = 0.157;
  const height = 0.894;
  const tilt = degToRad(23);
  const color = finishes[finish];

  const inset = 0.021;
  const r = 0.026;
  const shape = new THREE.Shape();
  shape.moveTo(inset + r, 0);
  shape.lineTo(width - inset - r, 0);
  shape.quadraticCurveTo(width - inset, 0, width - inset + 0.003, r);
  shape.lineTo(width, depth - r);
  shape.quadraticCurveTo(width, depth, width - r, depth);
  shape.lineTo(r, depth);
  shape.quadraticCurveTo(0, depth, 0, depth - r);
  shape.lineTo(inset - 0.003, r);
  shape.quadraticCurveTo(inset, 0, inset + r, 0);
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth: 0.004,
    bevelSize: 0.0015,
    bevelThickness: 0.0015,
    bevelSegments: 3,
  });
  geometry.translate(-width / 2, -depth / 2, 0);

  const map = createBackplate(width, depth, tilt, finish);
  const glass = new THREE.MeshBasicMaterial({ map, transparent: true, depthWrite: false });
  const edge = new THREE.MeshStandardMaterial({
    color: '#fffaf8',
    transparent: true,
    depthWrite: false,
  });
  const mesh = new THREE.Mesh(geometry, [glass, edge]);
  // 뒷면 위로 살짝 보이는 맨 윗줄 키의 옆면 생성
  const key = new RoundedBoxGeometry(0.027, 0.022, 0.008, 3, 0.004);
  const keycap = new THREE.MeshStandardMaterial({
    color: color.key,
    transparent: true,
    depthWrite: false,
  });
  for (let i = 0; i < 13; i++) {
    const cap = new THREE.Mesh(key, keycap);
    cap.position.set((i - 6) * 0.03, depth / 2 - 0.014, -0.004);
    cap.renderOrder = -1;
    mesh.add(cap);
  }
  mesh.rotation.x = Math.PI / 2 - tilt;
  mesh.visible = false;
  const leftGlint = createKeyGlint(mesh, tilt);
  const rightGlint = createKeyGlint(mesh, tilt);

  function update(progress: number, timeMs: number, contact?: KeyContact) {
    const reveal = smoothstep(progress, 0.58, 1);
    mesh.visible = reveal > 0;
    glass.opacity = 0.84 * reveal;
    edge.opacity = 0.94 * reveal;
    keycap.opacity = reveal;
    mesh.position.set(0, height - (1 - reveal) * 0.09, 0.277);
    leftGlint(timeMs, progress, contact?.side === 'left' ? contact : undefined);
    rightGlint(timeMs, progress, contact?.side === 'right' ? contact : undefined);
  }
  const bottom = height - (depth / 2) * Math.sin(tilt) - 0.007;
  return { mesh, update, width, bottom };
}
