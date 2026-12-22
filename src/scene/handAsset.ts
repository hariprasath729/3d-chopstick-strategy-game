import * as THREE from 'three';
import binUrl from '../assets/hand.bin?url';
import masksUrl from '../assets/hand-masks.webp?url';
import normalUrl from '../assets/hand-normal.webp?url';

export interface HandAsset {
  geometry: THREE.BufferGeometry;
  /** Bind pose of every joint in hand space. */
  bind: THREE.Matrix4[];
  parents: number[];
  masks: THREE.Texture;
  normal: THREE.Texture;
}

const MAGIC = 0x484e4431;
const STRIDE = 24;

/** Unpacks the mesh written by scripts/bake-hand.mjs. */
function decode(buffer: ArrayBuffer) {
  const v = new DataView(buffer);
  if (v.getUint32(0, true) !== MAGIC) throw new Error('hand.bin is not a baked hand');
  const verts = v.getUint32(4, true);
  const indices = v.getUint32(8, true);
  const joints = v.getUint32(12, true);
  const box = Array.from({ length: 6 }, (_, i) => v.getFloat32(16 + i * 4, true));

  const bind: THREE.Matrix4[] = [];
  const parents: number[] = [];
  for (let j = 0; j < joints; j++) {
    bind.push(new THREE.Matrix4().fromArray(Array.from({ length: 16 }, (_, k) => v.getFloat32(40 + j * 64 + k * 4, true))));
    parents.push(v.getInt32(40 + joints * 64 + j * 4, true));
  }

  const head = 40 + joints * 68;
  const pos = new Float32Array(verts * 3);
  const nor = new Float32Array(verts * 3);
  const uv = new Float32Array(verts * 2);
  const hand = new Float32Array(verts * 2);
  const si = new Uint8Array(verts * 4);
  const sw = new Uint8Array(verts * 4);
  for (let i = 0; i < verts; i++) {
    const o = head + i * STRIDE;
    for (let k = 0; k < 3; k++) {
      pos[i * 3 + k] = box[k] + (v.getUint16(o + k * 2, true) / 65535) * (box[k + 3] - box[k]);
      nor[i * 3 + k] = v.getInt8(o + 8 + k) / 127;
    }
    hand[i * 2] = v.getUint8(o + 6);
    hand[i * 2 + 1] = v.getUint8(o + 7) / 255;
    uv[i * 2] = v.getUint16(o + 12, true) / 65535;
    uv[i * 2 + 1] = v.getUint16(o + 14, true) / 65535;
    for (let k = 0; k < 4; k++) {
      si[i * 4 + k] = v.getUint8(o + 16 + k);
      sw[i * 4 + k] = v.getUint8(o + 20 + k);
    }
  }

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setAttribute('aHand', new THREE.BufferAttribute(hand, 2));
  g.setAttribute('skinIndex', new THREE.BufferAttribute(si, 4));
  g.setAttribute('skinWeight', new THREE.BufferAttribute(sw, 4, true));
  g.setIndex(new THREE.BufferAttribute(new Uint16Array(buffer.slice(head + verts * STRIDE, head + verts * STRIDE + indices * 2)), 1));
  return { geometry: g, bind, parents };
}

export async function loadHandAsset(anisotropy: number): Promise<HandAsset> {
  const tex = new THREE.TextureLoader();
  const [buffer, masks, normal] = await Promise.all([
    fetch(binUrl).then((r) => r.arrayBuffer()),
    tex.loadAsync(masksUrl),
    tex.loadAsync(normalUrl),
  ]);
  for (const t of [masks, normal]) {
    t.flipY = false;
    t.colorSpace = THREE.NoColorSpace;
    t.anisotropy = anisotropy;
  }
  return { ...decode(buffer), masks, normal };
}
