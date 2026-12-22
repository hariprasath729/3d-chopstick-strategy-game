import * as THREE from 'three';
import gsap from 'gsap';
import { radialTexture } from './textures';
import { TABLE_LAYER } from './mirror';

export interface Burst {
  at: THREE.Vector3;
  color: THREE.Color;
  count: number;
  speed?: number;
  /** Extra upward push. */
  lift?: number;
  life?: number;
  size?: number;
  gravity?: number;
  /** Seconds of streak left behind each spark. */
  trail?: number;
  /** Radius of the starting cloud. */
  spread?: number;
}

const CAP = 1600;

/** Sparks simulated on the GPU: each one is a quad stretched along its own path. */
export class Sparks {
  readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  private cursor = 0;
  private readonly time = { value: 0 };
  private readonly attrs: Record<'aPos' | 'aVel' | 'aMeta' | 'aTint', THREE.InstancedBufferAttribute>;

  constructor() {
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0], 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    const make = (n: number) => new THREE.InstancedBufferAttribute(new Float32Array(CAP * n), n).setUsage(THREE.DynamicDrawUsage);
    this.attrs = { aPos: make(3), aVel: make(3), aMeta: make(4), aTint: make(4) };
    Object.entries(this.attrs).forEach(([k, a]) => g.setAttribute(k, a));
    this.attrs.aMeta.array.fill(-99);
    g.instanceCount = CAP;
    this.mesh = new THREE.Mesh(
      g,
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        uniforms: { uT: this.time },
        vertexShader: /* glsl */ `
          attribute vec3 aPos, aVel; attribute vec4 aMeta, aTint; // meta: birth, life, size, gravity; tint.a: trail
          uniform float uT; varying vec2 vQ; varying vec3 vC;
          vec3 path( float s ){
            vec3 p = aPos + aVel * ( 1.0 - exp( -2.4 * s ) ) / 2.4;
            p.y -= 0.5 * aMeta.w * s * s;
            if ( length( p.xz ) < 5.4 && aPos.y > 0.0 ) p.y = max( p.y, 0.025 );
            return p;
          }
          void main(){
            float s = uT - aMeta.x, k = s / aMeta.y;
            if ( k < 0.0 || k > 1.0 ) { gl_Position = vec4( 2.0, 2.0, 2.0, 1.0 ); return; }
            vec3 a = ( viewMatrix * vec4( path( s ), 1.0 ) ).xyz;
            vec3 b = ( viewMatrix * vec4( path( max( 0.0, s - aTint.a ) ), 1.0 ) ).xyz;
            vec2 d = a.xy - b.xy; float l = length( d );
            d = l > 0.0001 ? d / l : vec2( 0.0, 1.0 );
            float w = aMeta.z * ( 1.0 - 0.65 * k );
            vec3 p = mix( b, a, position.y + 0.5 );
            p.xy += vec2( d.y, -d.x ) * position.x * w + d * position.y * w;
            vQ = position.xy * 2.0;
            vC = aTint.rgb * ( 1.0 - k * k ) * smoothstep( 0.0, 0.03, k );
            gl_Position = projectionMatrix * vec4( p, 1.0 );
          }`,
        fragmentShader: /* glsl */ `
          varying vec2 vQ; varying vec3 vC;
          void main(){ float a = exp( - vQ.x * vQ.x * 5.0 ) * ( 1.0 - smoothstep( 0.55, 1.0, abs( vQ.y ) ) ) - 0.007; gl_FragColor = vec4( vC * max( a, 0.0 ), 1.0 ); }`,
      }),
    );
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 5;
  }

  emit({ at, color, count, speed = 4, lift = 1.5, life = 0.8, size = 0.05, gravity = 7, trail = 0.045, spread = 0.05 }: Burst) {
    const { aPos, aVel, aMeta, aTint } = this.attrs;
    for (let i = 0; i < count; i++) {
      const k = this.cursor;
      this.cursor = (k + 1) % CAP;
      const a = Math.random() * Math.PI * 2;
      const z = Math.random() * 2 - 1;
      const r = Math.sqrt(1 - z * z);
      const v = speed * (0.25 + Math.random() ** 2 * 1.1);
      const dx = r * Math.cos(a);
      const dy = z;
      const dz = r * Math.sin(a);
      aPos.setXYZ(k, at.x + dx * spread, at.y + dy * spread, at.z + dz * spread);
      aVel.setXYZ(k, dx * v, Math.abs(dy) * v * 0.8 + lift * Math.random(), dz * v);
      aMeta.setXYZW(k, this.time.value + Math.random() * 0.03, life * (0.45 + Math.random() * 0.75), size * (0.5 + Math.random()), gravity);
      const hot = Math.random() < 0.3 ? 0.55 : 0.1;
      const gain = 1.6 + Math.random() * 2.2;
      aTint.setXYZW(k, (color.r + hot) * gain, (color.g + hot) * gain, (color.b + hot) * gain, trail);
    }
    Object.values(this.attrs).forEach((x) => (x.needsUpdate = true));
  }

  update(t: number) {
    this.time.value = t;
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}

/** Specks drifting through the light over the table. */
export class Dust {
  readonly points: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
  constructor(violet: THREE.Color, blue: THREE.Color, count = 170) {
    const p = new Float32Array(count * 3);
    const s = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      p[i * 3] = (Math.random() - 0.5) * 15;
      p[i * 3 + 1] = Math.random() * 6 + 0.2;
      p[i * 3 + 2] = (Math.random() - 0.5) * 13;
      s[i] = Math.random();
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(p, 3));
    g.setAttribute('aSeed', new THREE.BufferAttribute(s, 1));
    this.points = new THREE.Points(
      g,
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        uniforms: { uT: { value: 0 }, uScale: { value: 400 }, uA: { value: violet }, uB: { value: blue } },
        vertexShader: /* glsl */ `
          attribute float aSeed; uniform float uT, uScale; uniform vec3 uA, uB; varying vec3 vC;
          void main(){
            vec3 p = position;
            p.y = mod( p.y + uT * ( 0.03 + aSeed * 0.05 ), 6.2 );
            p.x += sin( uT * 0.21 + aSeed * 40.0 ) * 0.5; p.z += cos( uT * 0.17 + aSeed * 27.0 ) * 0.5;
            vec4 v = viewMatrix * vec4( p, 1.0 );
            vC = mix( uA, uB, smoothstep( -4.0, 4.0, p.x ) ) * ( 0.25 + 0.5 * aSeed ) * ( 1.0 - smoothstep( 4.5, 6.2, p.y ) ) * smoothstep( 0.0, 0.7, p.y );
            gl_PointSize = uScale * ( 0.018 + 0.022 * aSeed ) / -v.z;
            gl_Position = projectionMatrix * v;
          }`,
        fragmentShader: 'varying vec3 vC; void main(){ float d = length( gl_PointCoord - 0.5 ) * 2.0; gl_FragColor = vec4( vC * ( 1.0 - smoothstep( 0.0, 1.0, d ) ), 1.0 ); }',
      }),
    );
    this.points.frustumCulled = false;
  }
  update(t: number, pixelsPerUnit: number) {
    this.points.material.uniforms.uT.value = t;
    this.points.material.uniforms.uScale.value = pixelsPerUnit;
  }
  dispose() {
    this.points.geometry.dispose();
    this.points.material.dispose();
  }
}

/** Shock rings that spread over the table and the flash at the point of contact. */
export class Impacts {
  readonly group = new THREE.Group();
  private readonly ringGeo = new THREE.RingGeometry(0.86, 1, 80).rotateX(-Math.PI / 2);
  private readonly glow = radialTexture([[0, 'rgba(255,255,255,1)'], [0.18, 'rgba(255,255,255,.55)'], [0.45, 'rgba(255,255,255,.12)'], [1, 'rgba(255,255,255,0)']]);
  private readonly rings: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>[] = [];
  private readonly flashes: THREE.Sprite[] = [];
  private next = 0;

  constructor() {
    const add = { transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0 } as const;
    for (let i = 0; i < 6; i++) {
      const r = new THREE.Mesh(this.ringGeo, new THREE.MeshBasicMaterial(add));
      r.position.y = 0.012;
      r.visible = false;
      r.layers.set(TABLE_LAYER);
      const f = new THREE.Sprite(new THREE.SpriteMaterial({ ...add, map: this.glow, depthTest: false }));
      f.visible = false;
      f.renderOrder = 4;
      this.rings.push(r);
      this.flashes.push(f);
      this.group.add(r, f);
    }
  }

  hit(at: THREE.Vector3, color: THREE.Color, power = 1) {
    const i = this.next;
    this.next = (i + 1) % this.rings.length;
    const r = this.rings[i];
    const f = this.flashes[i];
    r.position.x = at.x;
    r.position.z = at.z;
    r.material.color.copy(color).multiplyScalar(2.2);
    r.visible = f.visible = true;
    gsap.killTweensOf([r.scale, r.material, f.scale, f.material]);
    gsap.fromTo(r.scale, { x: 0.2, z: 0.2, y: 1 }, { x: 2.1 * power, z: 2.1 * power, duration: 0.65, ease: 'power3.out' });
    gsap.fromTo(r.material, { opacity: 0.9 }, { opacity: 0, duration: 0.65, ease: 'power2.out', onComplete: () => void (r.visible = false) });
    f.position.copy(at);
    f.material.color.copy(color).lerp(new THREE.Color(1, 1, 1), 0.22).multiplyScalar(1.5);
    gsap.fromTo(f.scale, { x: 0.5, y: 0.5 }, { x: 1.7 * power, y: 1.7 * power, duration: 0.2, ease: 'power2.out' });
    gsap.fromTo(f.material, { opacity: 0.9 }, { opacity: 0, duration: 0.22, ease: 'power2.in', onComplete: () => void (f.visible = false) });
  }

  dispose() {
    this.ringGeo.dispose();
    this.glow.dispose();
    this.rings.forEach((r) => r.material.dispose());
    this.flashes.forEach((f) => f.material.dispose());
  }
}
