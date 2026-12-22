import * as THREE from 'three';
import gsap from 'gsap';
import type { HandAsset } from './handAsset';
import { makeHandUniforms, makeOutlineMaterial, makeSkinMaterial, type SkinUniforms } from './skin';
import { TALLY, cuffLightGeometry, sleeveGeometry, tallyGeometry } from './sleeve';
import { weaveTexture } from './textures';

const DEG = Math.PI / 180;

/** Degrees of flex at [knuckle, middle joint, end joint]. */
const CURLED = [82, 100, 58];
const STRAIGHT = [3, 5, 3];
/** Curled fingers close ranks; the mesh was modelled with them splayed. */
const GATHER = [-3, 0, 9, 17];
/** Sideways fan of the raised fingers, per count. */
const FAN = [
  [0, 0, 0, 0],
  [1, 0, 0, 0],
  [7, -5, 0, 0],
  [6, 0, -3, 0],
  [6, 1, -2, -3],
  [11, 3, -5, -10],
];
/** Thumb joint angles per count, solved offline so the thumb rests on the fingers without cutting through them. */
const THUMB = [
  [-11, 46, 26, -54, 5, -57],
  [-23, 24, 14, -40, 12, -54],
  [-22, 25, 5, -48, 12, -52],
  [-34, 30, -6, -49, 12, -42],
  [-26, 15, -7, -56, 12, -72],
  [6, -10, 4, 6, 0, 8],
];

const keyed = (v: number[]) => Object.fromEntries(v.map((x, i) => [i, x])) as Record<number, number>;
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const ramp = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Meshes and materials every hand can share. */
export class HandKit {
  readonly sleeve = sleeveGeometry();
  readonly cuff = cuffLightGeometry();
  readonly tally = tallyGeometry();
  readonly weave = weaveTexture();
  readonly dark = new THREE.MeshStandardMaterial({ color: 0x1a1724, roughness: 0.35, metalness: 0.8 });
  readonly proxy = new THREE.BoxGeometry(1.5, 1.3, 2.5).translate(0.05, 0.2, -0.2);
  readonly proxyMaterial = new THREE.MeshBasicMaterial({ visible: false });
  constructor(readonly asset: HandAsset) {}

  dispose() {
    [this.sleeve, this.cuff, this.tally, this.proxy, this.asset.geometry].forEach((g) => g.dispose());
    [this.dark, this.proxyMaterial].forEach((m) => m.dispose());
    [this.weave, this.asset.masks, this.asset.normal].forEach((t) => t.dispose());
  }
}

export interface FingerOptions {
  duration?: number;
  stagger?: number;
  ease?: string;
}

export class Hand {
  /** Fixed spot on the table, facing the opponent. */
  readonly root = new THREE.Group();
  /** Everything that moves. Offsets are in player space: -Z is towards the opponent. */
  readonly body = new THREE.Group();
  readonly proxy: THREE.Mesh;

  /** Raised amount of index, middle, ring, pinky. */
  readonly fingers = { 0: 1, 1: 0, 2: 0, 3: 0 } as Record<number, number>;
  private readonly fan = { 0: 1, 1: 0, 2: 0, 3: 0 } as Record<number, number>;
  private readonly thumb = keyed(THUMB[1]);
  readonly pose = { x: 0, y: 0, z: 0, pitch: 0, yaw: 0, roll: 0, bend: 0, turn: 0, tap: 0, sway: 1 };
  readonly look = { out: 0, glow: 0, line: 0, cuff: 1 };
  /** Smoothed every frame by the stage: raises a picked hand and leans it towards a drag. */
  readonly ease = { lift: 0, x: 0, z: 0 };

  count = 1;
  readonly color: THREE.Color;
  private readonly bones: THREE.Bone[] = [];
  private readonly rest: THREE.Quaternion[] = [];
  private readonly uniforms = makeHandUniforms();
  private readonly lineColor = { value: new THREE.Color() };
  private readonly lineWidth = { value: 0.02 };
  private readonly outline: THREE.SkinnedMesh;
  private readonly cuffMaterial: THREE.MeshBasicMaterial;
  private readonly tallyOn: THREE.MeshBasicMaterial;
  private readonly tallies: THREE.Mesh[];
  private readonly owned: THREE.Material[] = [];
  private readonly q = new THREE.Quaternion();
  private readonly e = new THREE.Euler();

  constructor(
    private readonly kit: HandKit,
    skin: SkinUniforms,
    color: string,
    readonly side: 'left' | 'right',
    private readonly seed: number,
  ) {
    const { asset } = kit;
    this.color = new THREE.Color(color);
    const mirror = new THREE.Group();
    if (side === 'left') mirror.scale.x = -1;
    this.root.add(this.body);
    this.body.add(mirror);

    // skeleton: rebuilt as a real hierarchy so fingers bend from the knuckle
    asset.bind.forEach((m, i) => {
      const b = new THREE.Bone();
      const p = asset.parents[i];
      const local = p < 0 ? m.clone() : asset.bind[p].clone().invert().multiply(m);
      local.decompose(b.position, b.quaternion, b.scale);
      this.rest.push(b.quaternion.clone());
      this.bones.push(b);
      if (p >= 0) this.bones[p].add(b);
    });
    const skeleton = new THREE.Skeleton(this.bones, asset.bind.map((m) => m.clone().invert()));

    const skinMaterial = makeSkinMaterial(asset, skin, this.uniforms);
    const mesh = new THREE.SkinnedMesh(asset.geometry, skinMaterial);
    mesh.add(this.bones[0]);
    mesh.bind(skeleton, new THREE.Matrix4());
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.frustumCulled = false;

    const outlineMaterial = makeOutlineMaterial(this.lineColor, this.lineWidth);
    this.outline = new THREE.SkinnedMesh(asset.geometry, outlineMaterial);
    this.outline.bind(skeleton, new THREE.Matrix4());
    this.outline.frustumCulled = false;
    this.outline.visible = false;
    mirror.add(mesh, this.outline);

    const cloth = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color(color).lerp(new THREE.Color('#0a090e'), 0.975),
      roughness: 0.88,
      sheen: 1,
      sheenRoughness: 0.5,
      sheenColor: new THREE.Color(color).lerp(new THREE.Color('#8a86a0'), 0.35).multiplyScalar(0.11),
      bumpMap: kit.weave,
      bumpScale: 0.7,
      vertexColors: true,
      transparent: true,
    });
    const sleeve = new THREE.Mesh(kit.sleeve, cloth);
    sleeve.castShadow = sleeve.receiveShadow = true;
    sleeve.frustumCulled = false;
    this.cuffMaterial = new THREE.MeshBasicMaterial({ color });
    const cuff = new THREE.Mesh(kit.cuff, this.cuffMaterial);
    this.tallyOn = new THREE.MeshBasicMaterial({ color });
    this.tallies = TALLY.map(({ position, roll }) => {
      const bar = new THREE.Mesh(kit.tally, kit.dark);
      bar.position.copy(position);
      bar.rotation.z = roll;
      return bar;
    });
    mirror.add(sleeve, cuff, ...this.tallies);

    this.proxy = new THREE.Mesh(kit.proxy, kit.proxyMaterial);
    mirror.add(this.proxy);
    this.owned.push(skinMaterial, outlineMaterial, cloth, this.cuffMaterial, this.tallyOn);
    this.snap(1);
  }

  /** Jump straight to a finger count. */
  snap(count: number) {
    this.count = count;
    for (let k = 0; k < 4; k++) {
      this.fingers[k] = count > k ? 1 : 0;
      this.fan[k] = FAN[count][k];
    }
    THUMB[count].forEach((v, i) => (this.thumb[i] = v));
    this.look.out = count ? 0 : 1;
    this.showTally(count);
  }

  showTally(count: number) {
    this.tallies.forEach((bar, i) => (bar.material = i < count ? this.tallyOn : this.kit.dark));
  }

  /** Unrolls or folds fingers one after another. 5 is the overloaded, fully open hand. */
  fingersTo(count: number, { duration = 0.4, stagger = 0.075, ease = 'back.out(1.6)' }: FingerOptions = {}) {
    const tl = gsap.timeline();
    const opening = count > this.count;
    this.count = count;
    let step = 0;
    for (let i = 0; i < 4; i++) {
      const k = opening ? i : 3 - i;
      const target = count > k ? 1 : 0;
      if (Math.abs(this.fingers[k] - target) < 0.01) continue;
      const at = step++ * stagger;
      tl.to(this.fingers, { [k]: target, duration, ease: target ? ease : 'power2.inOut' }, at);
      tl.call(() => this.showTally(opening ? k + 1 : k), undefined, at + duration * 0.3);
    }
    tl.to(this.thumb, { ...keyed(THUMB[count]), duration: duration * 1.1, ease: 'power2.inOut' }, 0);
    tl.to(this.fan, { ...keyed(FAN[count]), duration, ease: 'power2.out' }, 0);
    tl.call(() => this.showTally(count), undefined, Math.max(0.01, tl.duration()));
    return tl;
  }

  private bend(i: number, x: number, y = 0, z = 0) {
    this.q.setFromEuler(this.e.set(x * DEG, y * DEG, z * DEG, 'YXZ'));
    this.bones[i].quaternion.copy(this.rest[i]).multiply(this.q);
  }

  update(t: number) {
    const { pose: p, look, fingers, fan, thumb, seed } = this;
    const idle = p.sway * (1 - look.out);
    const curl = this.uniforms.uCurl.value;
    let fist = 0;
    for (let k = 0; k < 4; k++) {
      const e = fingers[k];
      const c = 1 - Math.min(1, e);
      const over = Math.max(0, e - 1) * 90;
      const raised = 1 - c;
      const drift = Math.sin(t * (1.05 + k * 0.13) + seed * 3 + k * 1.7) * 1.7 * idle * raised;
      const j = 6 + k * 5;
      this.bend(j, -lerp(STRAIGHT[0], CURLED[0], ramp(0, 0.92, c)) + over - p.tap * 17 * raised + drift, lerp(fan[k], GATHER[k], c));
      this.bend(j + 1, -lerp(STRAIGHT[1], CURLED[1], ramp(0.04, 1, c)) + over * 0.3 - p.tap * 12 * raised + drift * 0.7);
      this.bend(j + 2, -lerp(STRAIGHT[2], CURLED[2], ramp(0, 0.96, c)) - p.tap * 6 * raised);
      curl[k + 2] = c;
      fist += c / 4;
    }
    curl[0] = fist * 0.9;
    curl[1] = 0.55 * fist;
    this.bend(1, thumb[0] + Math.sin(t * 0.9 + seed) * 0.8 * idle, thumb[1], thumb[2]);
    this.bend(2, thumb[3], thumb[4]);
    this.bend(3, thumb[5]);
    this.bend(0, p.bend + Math.sin(t * 0.8 + seed * 2) * 1.1 * idle, p.turn, 0);

    this.body.position.set(p.x + this.ease.x, p.y + this.ease.lift + Math.sin(t * 1.25 + seed * 2.3) * 0.022 * idle, p.z + this.ease.z);
    this.body.rotation.set(p.pitch * DEG, p.yaw * DEG, p.roll * DEG, 'YXZ');

    this.uniforms.uOut.value = look.out;
    this.uniforms.uGlow.value.copy(this.color).multiplyScalar(look.glow);
    this.outline.visible = look.line > 0.01;
    this.lineColor.value.copy(this.color).multiplyScalar(0.9 + look.line * 1.5);
    this.lineWidth.value = 0.012 + look.line * 0.016;
    (this.outline.material as THREE.Material).opacity = Math.min(1, look.line * 1.6);
    this.cuffMaterial.color.copy(this.color).multiplyScalar(lerp(0.03, 1.75, look.cuff * (1 - look.out)));
    this.tallyOn.color.copy(this.color).multiplyScalar(lerp(0.35, 1.9, look.cuff));
  }

  setColor(color: string) {
    this.color.set(color);
  }

  /** World position of a point given in hand space. */
  point(x: number, y: number, z: number, out = new THREE.Vector3()) {
    return this.body.localToWorld(out.set(this.side === 'left' ? -x : x, y, z));
  }

  killTweens() {
    gsap.killTweensOf([this.fingers, this.fan, this.thumb, this.pose, this.look]);
  }

  dispose() {
    this.killTweens();
    this.owned.forEach((m) => m.dispose());
  }
}
