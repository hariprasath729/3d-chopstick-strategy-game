import * as THREE from 'three';
import walnutUrl from '../assets/walnut.jpg?url';
import { TABLE_LAYER, type TableMirror } from './mirror';

export const VIOLET = '#8f5bff';
export const BLUE = '#2f94ff';
const TOP = 5.35; // radius of the wooden top
const FLOOR = -7.4;

/** Soft boxes for reflections: violet on one side, blue on the other, a neutral lamp overhead. */
export function studioEnvironment(renderer: THREE.WebGLRenderer) {
  const s = new THREE.Scene();
  s.background = new THREE.Color(0x05040a);
  const box = (color: string, power: number, w: number, h: number, x: number, y: number, z: number) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(power), side: THREE.DoubleSide }));
    m.position.set(x, y, z);
    m.lookAt(0, 0, 0);
    s.add(m);
  };
  box('#fff1e4', 7, 5, 2.4, 0, 9, 2);
  box(VIOLET, 5, 3, 9, -9, 3, 2);
  box(BLUE, 5, 3, 9, 9, 3, -2);
  box(VIOLET, 1.6, 8, 2, -5, 1.5, -9);
  box(BLUE, 1.6, 8, 2, 5, 1.5, -9);
  const pm = new THREE.PMREMGenerator(renderer);
  const rt = pm.fromScene(s, 0.035);
  pm.dispose();
  s.traverse((o) => {
    if (o instanceof THREE.Mesh) {
      o.geometry.dispose();
      (o.material as THREE.Material).dispose();
    }
  });
  return rt;
}

export interface Room {
  group: THREE.Group;
  /** 0 = player A's light leads, 1 = player B's. */
  side: { value: number };
  /** Direction on the floor in which the wall turns from violet to blue. */
  axis: { value: THREE.Vector2 };
  pads: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>[];
  key: THREE.SpotLight;
  update(t: number, energy: number): void;
  dispose(): void;
}

export async function buildRoom(mirror: TableMirror, padSpots: THREE.Vector3[], anisotropy: number): Promise<Room> {
  const group = new THREE.Group();
  const time = { value: 0 };
  const side = { value: 0.5 };
  const energy = { value: 0 };
  const axis = { value: new THREE.Vector2(1, 0) };
  const colorA = { value: new THREE.Color(VIOLET) };
  const colorB = { value: new THREE.Color(BLUE) };
  const trash: { dispose(): void }[] = [];
  const keep = <T extends { dispose(): void }>(x: T) => (trash.push(x), x);

  /* ---- table ---- */
  const walnut = keep(await new THREE.TextureLoader().loadAsync(walnutUrl));
  walnut.colorSpace = THREE.SRGBColorSpace;
  walnut.wrapS = walnut.wrapT = THREE.MirroredRepeatWrapping;
  walnut.anisotropy = anisotropy;
  const wood = keep(new THREE.MeshStandardMaterial({ map: walnut, bumpMap: walnut, bumpScale: 0.6, roughness: 0.42, color: 0xb9a8b4, envMapIntensity: 0.35 }));
  wood.onBeforeCompile = (s) => {
    s.uniforms.tMirror = { value: mirror.target.texture };
    s.uniforms.uMirror = { value: mirror.matrix };
    s.uniforms.uMirrorOn = mirror.strength;
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nuniform mat4 uMirror;\nvarying vec4 vMirror;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvMirror = uMirror * modelMatrix * vec4( transformed, 1.0 );');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D tMirror;\nuniform float uMirrorOn;\nvarying vec4 vMirror;')
      .replace(
        '#include <roughnessmap_fragment>',
        /* glsl */ `#include <roughnessmap_fragment>
        float grain = dot( diffuseColor.rgb, vec3( 0.4, 0.4, 0.2 ) );
        roughnessFactor = clamp( roughnessFactor + 0.16 - grain * 1.1, 0.24, 0.7 );`,
      )
      .replace(
        '#include <opaque_fragment>',
        /* glsl */ `
        if ( uMirrorOn > 0.5 ) {
          vec2 muv = vMirror.xy / vMirror.w + ( normal.xy - vec2( 0.0, normal.y ) ) * 0.004;
          vec3 m = texture2D( tMirror, muv, 1.0 ).rgb * 0.34;
          m += texture2D( tMirror, muv + vec2( 0.0, 0.009 ), 2.2 ).rgb * 0.22;
          m += texture2D( tMirror, muv - vec2( 0.0, 0.009 ), 2.2 ).rgb * 0.22;
          m += texture2D( tMirror, muv + vec2( 0.003, 0.021 ), 3.2 ).rgb * 0.11;
          m += texture2D( tMirror, muv - vec2( 0.003, 0.021 ), 3.2 ).rgb * 0.11;
          float facing = saturate( dot( normalize( vViewPosition ), geometryNormal ) );
          float fres = 0.05 + 0.95 * pow( 1.0 - facing, 4.0 );
          outgoingLight = outgoingLight * ( 1.0 - fres * 0.6 ) + min( m, vec3( 6.0 ) ) * ( fres + 0.055 );
        }
        #include <opaque_fragment>`,
      );
  };
  const topGeo = keep(new THREE.CircleGeometry(TOP, 96).rotateX(-Math.PI / 2));
  {
    const p = topGeo.attributes.position;
    const uv = topGeo.attributes.uv;
    for (let i = 0; i < p.count; i++) uv.setXY(i, p.getX(i) / 10.5 + 0.5, p.getZ(i) / 6.9 + 0.5);
  }
  const top = new THREE.Mesh(topGeo, wood);
  top.receiveShadow = true;
  top.layers.set(TABLE_LAYER);
  group.add(top);

  const rimMaterial = keep(new THREE.MeshStandardMaterial({ color: 0x0c0a13, roughness: 0.46, metalness: 0.55, envMapIntensity: 0.6 }));
  const profile = [
    [TOP - 0.01, -0.02], [TOP, 0.012], [TOP + 0.06, 0.04], [TOP + 0.13, 0.045], [TOP + 0.15, 0.005], [TOP + 0.22, 0.005], [TOP + 0.24, 0.045],
    [TOP + 0.38, 0.035], [TOP + 0.46, -0.03], [TOP + 0.47, -0.26], [TOP + 0.38, -0.36], [4.2, -0.52], [1.6, -0.75], [0.75, -1.4], [0.62, -3.6], [0.85, -6.4], [2.4, FLOOR + 0.08], [2.4, FLOOR],
  ].map(([x, y]) => new THREE.Vector2(x, y));
  const rim = new THREE.Mesh(keep(new THREE.LatheGeometry(profile, 128)), rimMaterial);
  rim.receiveShadow = true;
  rim.layers.set(TABLE_LAYER);
  group.add(rim);

  // light strip set into the rim: violet along player A's half, blue along B's
  const stripMaterial = keep(
    new THREE.ShaderMaterial({
      uniforms: { uT: time, uSide: side, uE: energy, uA: colorA, uB: colorB },
      vertexShader: 'varying vec3 vP; void main(){ vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 ); }',
      fragmentShader: /* glsl */ `
        uniform float uT, uSide, uE; uniform vec3 uA, uB; varying vec3 vP;
        void main(){
          float a = atan( vP.x, vP.z );
          float k = smoothstep( -0.35, 0.35, -vP.z );
          float lead = mix( 1.0 - uSide, uSide, k );
          float run = 0.5 + 0.5 * sin( abs( a ) * 7.0 - uT * 2.2 );
          vec3 c = mix( uA, uB, k ) * ( 0.22 + 1.35 * lead * ( 0.72 + 0.28 * run ) + uE * 4.0 );
          gl_FragColor = vec4( c, 1.0 );
        }`,
    }),
  );
  const strip = new THREE.Mesh(keep(new THREE.TorusGeometry(TOP + 0.185, 0.026, 8, 160).rotateX(Math.PI / 2)), stripMaterial);
  strip.position.y = 0.024;
  strip.layers.set(TABLE_LAYER);
  group.add(strip);

  // metal inlays: centre line and a ring under every hand
  const inlay = keep(new THREE.MeshStandardMaterial({ color: 0x8d86a8, roughness: 0.52, metalness: 1, envMapIntensity: 0.9 }));
  const flat = (g: THREE.BufferGeometry, m: THREE.Material, y: number) => {
    const o = new THREE.Mesh(keep(g.rotateX(-Math.PI / 2)), m);
    o.position.y = y;
    o.receiveShadow = true;
    o.layers.set(TABLE_LAYER);
    group.add(o);
    return o;
  };
  [-1, 1].forEach((d) => {
    flat(new THREE.PlaneGeometry(TOP - 0.62, 0.016), inlay, 0.004).position.x = d * ((TOP - 0.62) / 2 + 0.56);
  });
  flat(new THREE.RingGeometry(0.54, 0.556, 72), inlay, 0.004);
  flat(new THREE.RingGeometry(0.46, 0.465, 72), inlay, 0.004);
  const pads = padSpots.map((spot, i) => {
    const r = flat(new THREE.RingGeometry(1.02, 1.034, 96), inlay, 0.004);
    r.position.x = spot.x;
    r.position.z = spot.z;
    const m = keep(new THREE.MeshBasicMaterial({ color: i < 2 ? VIOLET : BLUE, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }));
    const glow = flat(new THREE.RingGeometry(1.0, 1.054, 96), m, 0.007) as Room['pads'][number];
    glow.position.x = spot.x;
    glow.position.z = spot.z;
    return glow;
  });

  /* ---- the slatted wall: backlit lattice, violet to blue ---- */
  const R = 21;
  const H = 12.5;
  const glowMaterial = keep(
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      uniforms: { uT: time, uSide: side, uE: energy, uA: colorA, uB: colorB, uAxis: axis },
      vertexShader: 'varying vec3 vP; varying vec2 vUv; void main(){ vP = position; vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 ); }',
      fragmentShader: /* glsl */ `
        uniform float uT, uSide, uE; uniform vec2 uAxis; uniform vec3 uA, uB; varying vec3 vP; varying vec2 vUv;
        float h( vec2 p ){ return fract( sin( dot( p, vec2( 41.3, 289.1 ) ) ) * 43758.5 ); }
        float n( vec2 p ){ vec2 i = floor( p ), f = fract( p ); f = f * f * ( 3.0 - 2.0 * f );
          return mix( mix( h( i ), h( i + vec2( 1, 0 ) ), f.x ), mix( h( i + vec2( 0, 1 ) ), h( i + vec2( 1, 1 ) ), f.x ), f.y ); }
        void main(){
          vec3 d = normalize( vec3( vP.x, 0.0, vP.z ) );
          float across = dot( d.xz, uAxis );
          float k = smoothstep( -0.75, 0.75, across );
          vec3 c = mix( uA, uB, k );
          float drift = n( vec2( d.x * 3.0 + d.z + uT * 0.05, vUv.y * 2.0 - uT * 0.09 ) ) * 0.65 + n( vec2( d.x * 9.0 - uT * 0.1, vUv.y * 5.0 ) ) * 0.35;
          float up = smoothstep( 0.0, 0.16, vUv.y ) * pow( 1.0 - vUv.y, 1.5 );
          float lead = mix( 1.0 - uSide, uSide, k );
          float gap = 1.0 - 0.75 * exp( - across * across * 7.0 );
          gl_FragColor = vec4( c * up * ( 0.12 + 1.15 * drift * drift ) * gap * ( 0.55 + 0.9 * lead + uE * 1.6 ), 1.0 );
        }`,
    }),
  );
  const wallGeo = keep(new THREE.CylinderGeometry(R, R, H, 96, 1, true));
  const slatGeo = keep(new THREE.BoxGeometry(0.34, H, 0.5));
  const slatMaterial = keep(new THREE.MeshStandardMaterial({ color: 0x0b0911, roughness: 0.55, metalness: 0.2, envMapIntensity: 0.25 }));
  const COUNT = 132;
  const addWall = (flip: boolean) => {
    const g = new THREE.Group();
    const wall = new THREE.Mesh(wallGeo, glowMaterial);
    const slats = new THREE.InstancedMesh(slatGeo, slatMaterial, COUNT);
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    for (let i = 0; i < COUNT; i++) {
      const a = (i / COUNT) * Math.PI * 2;
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), a);
      m.compose(new THREE.Vector3(Math.sin(a) * (R - 1.6), 0, Math.cos(a) * (R - 1.6)), q, new THREE.Vector3(1, 1, 1));
      slats.setMatrixAt(i, m);
    }
    trash.push(slats);
    g.add(wall, slats);
    g.position.y = FLOOR + (flip ? -H / 2 : H / 2);
    if (flip) {
      g.scale.y = -1;
      g.traverse((o) => o.layers.set(TABLE_LAYER));
    }
    group.add(g);
  };
  addWall(false);
  addWall(true); // seen through the floor, this is its reflection

  const floorMaterial = keep(
    new THREE.ShaderMaterial({
      transparent: true,
      uniforms: { uSide: side, uA: colorA, uB: colorB },
      vertexShader: 'varying vec3 vP; void main(){ vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 ); }',
      fragmentShader: /* glsl */ `
        uniform float uSide; uniform vec3 uA, uB; varying vec3 vP;
        void main(){
          float r = length( vP.xz );
          float k = smoothstep( -8.0, 8.0, vP.x );
          vec3 pool = mix( uA, uB, k ) * 0.02 * ( 1.0 - smoothstep( 9.0, 21.0, r ) );
          gl_FragColor = vec4( vec3( 0.004, 0.0035, 0.008 ) + pool, mix( 0.9, 0.66, smoothstep( 9.0, 20.0, r ) ) );
        }`,
    }),
  );
  const floor = new THREE.Mesh(keep(new THREE.CircleGeometry(R, 72).rotateX(-Math.PI / 2)), floorMaterial);
  floor.position.y = FLOOR;
  floor.layers.set(TABLE_LAYER);
  group.add(floor);

  /* ---- lights ---- */
  const spot = (color: string, power: number, x: number, y: number, z: number, angle: number) => {
    const l = new THREE.SpotLight(color, power, 40, angle, 0.95, 1.6);
    l.position.set(x, y, z);
    l.target.position.set(0, 0, 0);
    group.add(l, l.target);
    return l;
  };
  const key = spot('#ffe6d0', 128, -2.6, 10, 3.6, 0.52);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.camera.near = 4;
  key.shadow.camera.far = 18;
  key.shadow.bias = -0.0006;
  key.shadow.normalBias = 0.018;
  key.shadow.radius = 5;
  const washA = spot(VIOLET, 230, -8.5, 4.2, 5.5, 0.72);
  const washB = spot(BLUE, 230, 8.5, 4.2, -5.5, 0.72);
  const backA = spot(BLUE, 120, -5.5, 5.5, -9, 0.6);
  const backB = spot(VIOLET, 120, 5.5, 5.5, 9, 0.6);

  return {
    group,
    side,
    axis,
    pads,
    key,
    update(t, e) {
      time.value = t;
      energy.value = e;
      const s = side.value;
      washA.intensity = 95 + 130 * (1 - s) + e * 240;
      washB.intensity = 95 + 130 * s + e * 240;
      backA.intensity = 90 + 60 * (1 - s);
      backB.intensity = 90 + 60 * s;
    },
    dispose() {
      trash.forEach((d) => d.dispose());
      key.shadow.map?.dispose();
    },
  };
}
