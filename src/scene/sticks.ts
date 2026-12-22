import * as THREE from 'three';
import gsap from 'gsap';
import { logoLines } from '../lib/glyphs';
import { BLUE, VIOLET } from './environment';

/**
 * One chopstick, one unit long: square lacquered handle at -0.5 tapering to a round tip.
 * `aPart` marks bare wood (0), lacquer (1) and the metal band between them (2).
 */
export function stickGeometry() {
  const rows: [number, number, number][] = [
    [-0.5, 0, 1], [-0.5, 0.86, 1], [-0.488, 1, 1], [-0.215, 0.93, 1],
    [-0.215, 0.98, 2], [-0.19, 0.97, 2],
    [-0.19, 0.91, 0], [0.2, 0.7, 0], [0.485, 0.55, 0], [0.5, 0.42, 0], [0.5, 0, 0],
  ];
  const around = 16;
  const pos: number[] = [];
  const part: number[] = [];
  const idx: number[] = [];
  rows.forEach(([y, r, p]) => {
    for (let i = 0; i <= around; i++) {
      const a = (i / around) * Math.PI * 2 + Math.PI / 4;
      // superellipse: squarish at the handle, round at the tip
      const n = 2 + 2.4 * Math.max(0, 0.35 - y);
      const c = Math.cos(a);
      const s = Math.sin(a);
      const k = r / Math.pow(Math.abs(c) ** n + Math.abs(s) ** n, 1 / n);
      pos.push(c * k, y, s * k);
      part.push(p);
    }
  });
  for (let j = 0; j < rows.length - 1; j++)
    for (let i = 0; i < around; i++) {
      const a = j * (around + 1) + i;
      const b = a + around + 1;
      idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aPart', new THREE.Float32BufferAttribute(part, 1));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** With `studio`, sticks ignore the room and carry their own light: a warm key, violet from the left, blue from the right. */
export function stickMaterial(env: number, studio = false) {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.42, metalness: 0, envMapIntensity: env });
  m.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aPart;\nvarying float vPart;\nvarying vec3 vStick;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvPart = aPart;\nvStick = position;');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vPart;\nvarying vec3 vStick;')
      .replace(
        '#include <color_fragment>',
        /* glsl */ `
        float lacquer = step( 0.5, vPart ) * step( vPart, 1.5 );
        float band = step( 1.5, vPart );
        float grain = sin( vStick.x * 19.0 + sin( vStick.y * 9.0 ) * 1.4 ) * 0.5 + sin( vStick.z * 27.0 + vStick.y * 5.0 ) * 0.5;
        vec3 wood = vec3( 0.83, 0.55, 0.285 ) * ( 1.0 + 0.09 * grain );
        diffuseColor.rgb = mix( mix( wood, vColor.rgb, lacquer ), vec3( 0.86, 0.60, 0.26 ), band );`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        '#include <roughnessmap_fragment>\nroughnessFactor = mix( mix( 0.46, 0.13, lacquer ), 0.22, band );',
      )
      .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor = band;');
    if (studio)
      s.fragmentShader = s.fragmentShader
        .replace('#include <lights_fragment_begin>', THREE.ShaderChunk.lights_fragment_begin.replace(/NUM_[A-Z_]*LIGHTS/g, '0'))
        .replace(
          '#include <aomap_fragment>',
          /* glsl */ `
          vec3 keyDir = normalize( vec3( -0.3, 0.72, 0.62 ) );
          float key = saturate( dot( normal, keyDir ) );
          float gloss = mix( 22.0, 150.0, lacquer );
          float shine = pow( saturate( dot( normal, normalize( keyDir + geometryViewDir ) ) ), gloss ) * mix( 0.22, 1.1, max( lacquer, band ) );
          reflectedLight.directDiffuse += diffuseColor.rgb * ( key * vec3( 1.0, 0.94, 0.88 ) * 1.3 + 0.06 );
          reflectedLight.directSpecular += vec3( 1.0, 0.94, 0.88 ) * shine;
          vec3 rim = vec3( 0.46, 0.2, 1.0 ) * pow( saturate( - normal.x ), 1.7 ) + vec3( 0.1, 0.46, 1.0 ) * pow( saturate( normal.x ), 1.7 );
          reflectedLight.directSpecular += rim * ( 0.34 + 0.4 * saturate( - normal.y ) );`,
        );
  };
  return m;
}

const THICK = 0.074;
const rand = (a: number, b: number) => a + Math.random() * (b - a);

interface Stick {
  home: THREE.Vector3;
  turn: THREE.Quaternion;
  length: number;
  away: THREE.Vector3;
  spin: THREE.Quaternion;
  /** 0 scattered, 1 in place. */
  at: number;
}

/** The game's name, built out of chopsticks. */
export class StickLogo {
  readonly group = new THREE.Group();
  readonly width: number;
  readonly height: number;
  private readonly sticks: Stick[];
  private readonly mesh: THREE.InstancedMesh;
  private readonly geometry = stickGeometry();
  private readonly material = stickMaterial(0.8, true);
  private timeline: gsap.core.Timeline | null = null;
  private readonly m = new THREE.Matrix4();
  private readonly p = new THREE.Vector3();
  private readonly q = new THREE.Quaternion();
  private readonly s = new THREE.Vector3();

  constructor() {
    const { width, height, strokes } = logoLines();
    this.width = width;
    this.height = height;
    this.mesh = new THREE.InstancedMesh(this.geometry, this.material, strokes.length);
    this.mesh.frustumCulled = false;
    const up = new THREE.Vector3(0, 1, 0);
    const a = new THREE.Color(VIOLET);
    const b = new THREE.Color(BLUE);
    this.sticks = strokes.map(([x1, y1, x2, y2], i) => {
      const dir = new THREE.Vector3(x2 - x1, y2 - y1, 0);
      const length = dir.length();
      const home = new THREE.Vector3((x1 + x2) / 2 - width / 2, (y1 + y2) / 2 - height / 2, Math.abs(dir.x) > Math.abs(dir.y) ? 0.075 : -0.02);
      dir.normalize();
      dir.z += rand(-0.03, 0.03); // laid by hand, never perfectly flat
      const tint = new THREE.Color().lerpColors(a, b, THREE.MathUtils.smoothstep((x1 + x2) / 2 / width, 0.12, 0.88)).multiplyScalar(0.8);
      this.mesh.setColorAt(i, tint);
      return {
        home,
        turn: new THREE.Quaternion().setFromUnitVectors(up, dir.normalize()),
        length: length + 0.03,
        away: new THREE.Vector3(home.x * rand(1.6, 3) + rand(-1.5, 1.5), home.y * rand(1, 2.5) + rand(-2.5, 3), rand(1, 6)),
        spin: new THREE.Quaternion().setFromEuler(new THREE.Euler(rand(-3, 3), rand(-3, 3), rand(-3, 3))),
        at: 0,
      };
    });
    this.group.add(this.mesh);
    this.group.visible = false;
    this.write();
  }

  assemble(onLand?: () => void) {
    this.timeline?.kill();
    this.group.visible = true;
    const tl = gsap.timeline();
    this.sticks.forEach((s, i) => {
      tl.to(s, { at: 1, duration: 0.95, ease: 'power3.out' }, 0.1 + i * 0.022);
      if (onLand && i % 4 === 0) tl.call(onLand, undefined, 0.45 + i * 0.022);
    });
    return (this.timeline = tl);
  }

  scatter(instant = false) {
    this.timeline?.kill();
    if (instant) {
      this.sticks.forEach((s) => (s.at = 0));
      this.group.visible = false;
      return;
    }
    const tl = gsap.timeline({ onComplete: () => void (this.group.visible = false) });
    this.sticks.forEach((s) => tl.to(s, { at: 0, duration: rand(0.5, 0.8), ease: 'power2.in' }, rand(0, 0.18)));
    this.timeline = tl;
  }

  private write() {
    this.sticks.forEach((s, i) => {
      const k = s.at;
      this.p.lerpVectors(s.away, s.home, k);
      this.p.z += Math.sin(k * Math.PI) * 0.8;
      this.q.slerpQuaternions(s.spin, s.turn, Math.min(1, k * 1.02));
      const size = THREE.MathUtils.smoothstep(k, 0, 0.35);
      this.s.set(THICK * size, s.length * size, THICK * size);
      this.mesh.setMatrixAt(i, this.m.compose(this.p, this.q, this.s));
    });
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  update() {
    if (this.timeline?.isActive() || this.dirty) {
      this.dirty = this.timeline?.isActive() ?? false;
      this.write();
    }
  }
  private dirty = true;

  dispose() {
    this.timeline?.kill();
    this.mesh.dispose();
    this.geometry.dispose();
    this.material.dispose();
  }
}

interface Falling {
  p: THREE.Vector3;
  v: THREE.Vector3;
  q: THREE.Quaternion;
  axis: THREE.Vector3;
  w: number;
  rest: number;
}

/** Chopsticks raining onto the table when somebody wins. */
export class StickRain {
  readonly mesh: THREE.InstancedMesh;
  private readonly geometry = stickGeometry();
  private readonly material = stickMaterial(1.1);
  private items: Falling[] = [];
  private age = 0;
  private readonly m = new THREE.Matrix4();
  private readonly dq = new THREE.Quaternion();
  private readonly s = new THREE.Vector3();
  private readonly lie = new THREE.Quaternion();
  private static readonly COUNT = 70;
  private static readonly SPAN = 7.5;

  constructor() {
    this.mesh = new THREE.InstancedMesh(this.geometry, this.material, StickRain.COUNT);
    this.mesh.castShadow = true;
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
  }

  drop(color: THREE.Color, z: number) {
    this.age = 0;
    this.mesh.visible = true;
    const c = new THREE.Color();
    this.items = Array.from({ length: StickRain.COUNT }, (_, i) => {
      this.mesh.setColorAt(i, c.copy(color).multiplyScalar(rand(0.25, 0.7)));
      return {
        p: new THREE.Vector3(rand(-4.2, 4.2), rand(6, 14), z * 0.4 + rand(-3.2, 3.2)),
        v: new THREE.Vector3(rand(-0.4, 0.4), rand(-3, -1), rand(-0.4, 0.4)),
        q: new THREE.Quaternion().setFromEuler(new THREE.Euler(rand(0, 6), rand(0, 6), rand(0, 6))),
        axis: new THREE.Vector3(rand(-1, 1), rand(-1, 1), rand(-1, 1)).normalize(),
        w: rand(2, 7),
        rest: 0,
      };
    });
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  clear() {
    this.mesh.visible = false;
    this.items = [];
  }

  update(dt: number) {
    if (!this.mesh.visible) return;
    this.age += dt;
    const fade = 1 - THREE.MathUtils.smoothstep(this.age, StickRain.SPAN - 1, StickRain.SPAN);
    if (fade <= 0) return this.clear();
    this.items.forEach((f, i) => {
      f.v.y -= 9.5 * dt;
      f.p.addScaledVector(f.v, dt);
      if (f.p.y < 0.05 && f.p.y > -1 && Math.hypot(f.p.x, f.p.z) < 5.4) {
        f.p.y = 0.05;
        f.v.y = Math.abs(f.v.y) > 1.2 ? -f.v.y * 0.3 : 0;
        f.v.x *= 0.7;
        f.v.z *= 0.7;
        f.w *= 0.45;
        f.rest = Math.min(1, f.rest + 0.34);
      }
      if (f.rest > 0) {
        // tip over until the stick lies flat
        const dir = new THREE.Vector3(0, 1, 0).applyQuaternion(f.q);
        dir.y = 0;
        this.lie.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
        f.q.slerp(this.lie, Math.min(1, dt * 14 * f.rest));
      } else f.q.premultiply(this.dq.setFromAxisAngle(f.axis, f.w * dt));
      const t = 0.045 * fade;
      this.mesh.setMatrixAt(i, this.m.compose(f.p, f.q, this.s.set(t, 1.15 * fade, t)));
    });
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  dispose() {
    this.mesh.dispose();
    this.geometry.dispose();
    this.material.dispose();
  }
}
