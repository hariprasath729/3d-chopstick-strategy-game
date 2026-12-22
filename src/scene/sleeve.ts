import * as THREE from 'three';

/** Everything here is in right-hand space: wrist near z 0.55, forearm running back along +Z. */
const AROUND = 44;
const CX = 0.095;
const CY = 0.375;
const RX = 0.34;
const RY = 0.29;
/** Pushes the whole sleeve back so the wrist shows. */
const BACK = 0.13;

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

// [z, radius scale] from inside the opening, over the lip, along the cuff and into the light groove
const CUFF: [number, number][] = [
  [0.74, 0.84],
  [0.48, 0.89],
  [0.415, 0.95],
  [0.4, 1.02],
  [0.415, 1.08],
  [0.46, 1.11],
  [0.63, 1.12],
  [0.665, 1.08],
  [0.68, 0.99],
  [0.74, 0.99],
  [0.755, 1.07],
  [0.8, 1.1],
];
const ROWS = 62;
const LENGTH = 8.2;

/** Tapered sleeve with bunched folds near the cuff, fading out before the elbow. */
export function sleeveGeometry() {
  const pos: number[] = [];
  const uv: number[] = [];
  const col: number[] = [];
  const idx: number[] = [];
  const ring = (z: number, k: number, s: number) => {
    const grow = 1 + 0.85 * smooth(0, 0.75, s);
    for (let i = 0; i <= AROUND; i++) {
      const a = (i / AROUND) * Math.PI * 2;
      const bunch = smooth(0, 0.035, s) * (1 - smooth(0.15, 0.42, s));
      const fold =
        bunch * 0.036 * Math.sin(s * 142 + 2.1 * Math.sin(a + 0.6) + 0.9 * Math.sin(a * 2 + 2)) +
        smooth(0.03, 0.2, s) * 0.05 * Math.sin(a * 2 + s * 25 + 1.4 * Math.sin(s * 34)) +
        smooth(0.05, 0.3, s) * 0.028 * Math.sin(a * 5 - s * 46);
      const r = k * grow + fold;
      pos.push(CX + 0.55 * s * s + Math.cos(a) * RX * r, CY + 0.1 * s + Math.sin(a) * RY * r, z + BACK);
      uv.push((i / AROUND) * 26, z * 13);
      const inside = z < 0.76 && k < 0.95 ? 0.12 : 1;
      col.push(inside, inside, inside, 1 - smooth(0.7, 0.97, s));
    }
  };
  CUFF.forEach(([z, k]) => ring(z, k, 0));
  for (let j = 1; j <= ROWS; j++) {
    const s = (j / ROWS) ** 1.25;
    ring(0.8 + s * LENGTH, 1.1, s);
  }
  const rows = CUFF.length + ROWS;
  for (let j = 0; j < rows - 1; j++)
    for (let i = 0; i < AROUND; i++) {
      const a = j * (AROUND + 1) + i;
      const b = a + AROUND + 1;
      idx.push(a, a + 1, b, b, a + 1, b + 1);
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 4));
  g.setIndex(idx);
  g.computeVertexNormals();
  // close the shading seam where the ring meets itself
  const n = g.attributes.normal as THREE.BufferAttribute;
  for (let j = 0; j < rows; j++) {
    const a = j * (AROUND + 1);
    const b = a + AROUND;
    const v = new THREE.Vector3().fromBufferAttribute(n, a).add(new THREE.Vector3().fromBufferAttribute(n, b)).normalize();
    n.setXYZ(a, v.x, v.y, v.z);
    n.setXYZ(b, v.x, v.y, v.z);
  }
  return g;
}

/** The strip of light set into the cuff. */
export function cuffLightGeometry() {
  class Loop extends THREE.Curve<THREE.Vector3> {
    getPoint(t: number, out = new THREE.Vector3()) {
      const a = t * Math.PI * 2;
      return out.set(CX + Math.cos(a) * RX * 1.045, CY + Math.sin(a) * RY * 1.045, 0.71 + BACK);
    }
  }
  return new THREE.TubeGeometry(new Loop(), 56, 0.017, 6, true);
}

/** Four short bars on top of the sleeve: one lights up per raised finger. */
export const TALLY = [-0.135, -0.045, 0.045, 0.135].map((x) => ({
  position: new THREE.Vector3(CX + x, CY + RY * 1.13 * Math.sqrt(1 - (x / RX) ** 2) + 0.012, 0.99 + BACK),
  roll: -Math.asin(x / RX) * 0.75,
}));
export const tallyGeometry = () => new THREE.CapsuleGeometry(0.0165, 0.2, 3, 8).rotateX(Math.PI / 2);
