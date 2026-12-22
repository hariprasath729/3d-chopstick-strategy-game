import * as THREE from 'three';

function canvas(w: number, h: number, draw: (c: CanvasRenderingContext2D) => void) {
  const el = document.createElement('canvas');
  el.width = w;
  el.height = h;
  draw(el.getContext('2d')!);
  return el;
}

/** Soft round falloff, used for contact shadows and sparks. */
export function radialTexture(stops: [number, string][], size = 128) {
  const t = new THREE.CanvasTexture(
    canvas(size, size, (c) => {
      const g = c.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
      stops.forEach(([o, s]) => g.addColorStop(o, s));
      c.fillStyle = g;
      c.fillRect(0, 0, size, size);
    }),
  );
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Twill weave as a height map, so sleeves read as cloth instead of plastic. */
export function weaveTexture() {
  const n = 64;
  const t = new THREE.CanvasTexture(
    canvas(n, n, (c) => {
      const img = c.createImageData(n, n);
      for (let y = 0; y < n; y++)
        for (let x = 0; x < n; x++) {
          const d = ((x + y) % 16) / 16;
          const across = Math.sin(d * Math.PI);
          const thread = 0.75 + 0.25 * Math.sin((((x - y + 64) % 8) / 8) * Math.PI);
          const v = Math.round(255 * across * thread);
          img.data.set([v, v, v, 255], (y * n + x) * 4);
        }
      c.putImageData(img, 0, 0);
    }),
  );
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  return t;
}
