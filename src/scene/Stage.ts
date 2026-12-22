import * as THREE from 'three';
import gsap from 'gsap';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { sound } from '../audio/Sound';
import type { Board, Player } from '../game/rules';
import { Hand, HandKit } from './Hand';
import { Dust, Impacts, Sparks } from './effects';
import { BLUE, VIOLET, buildRoom, studioEnvironment, type Room } from './environment';
import { loadHandAsset } from './handAsset';
import { TABLE_LAYER, TableMirror } from './mirror';
import { Governor, TIERS, isSoftware, type Tier } from './quality';
import { applyTone, makeSkinUniforms } from './skin';
import { StickLogo, StickRain } from './sticks';
import { radialTexture } from './textures';
import { HANDS, playerOf, sideOf, type GameStage, type HandId, type Hints, type Insets, type SplitPlay, type StageEvents, type StageSettings, type Strike, type View } from './types';

const DEG = Math.PI / 180;
const FOV = 30;
const X = 1.14;
const Z = 1.82;
const SPOTS = [[-X, Z], [X, Z], [X, -Z], [-X, -Z]].map(([x, z]) => new THREE.Vector3(x, 0, z));
const HOVER = 0.44;
const FIST = 0.27; // a closed fist resting on the wood
/** How far up the sleeve the finger count sits, for the near and the far player. */
const TAG = [1.55, 2.0];
const ELEVATION = { low: 0.62, classic: 0.86, above: 1.2 };

interface Shot {
  az: number;
  el: number;
  dist: number;
  x: number;
  y: number;
  z: number;
  /** Screen offset of the subject from the middle, in pixels. */
  ox: number;
  oy: number;
}

const corners = (x: number, y0: number, y1: number, z0: number, z1: number) =>
  [-x, x].flatMap((a) => [y0, y1].flatMap((b) => [z0, z1].map((c) => new THREE.Vector3(a, b, c))));

export class Stage implements GameStage {
  readonly plain = false;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 90);
  private readonly hands: Hand[] = [];
  private readonly shadows: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>[] = [];
  private readonly sparks = new Sparks();
  private readonly impacts = new Impacts();
  private readonly dust = new Dust(new THREE.Color(VIOLET), new THREE.Color(BLUE));
  private readonly logo = new StickLogo();
  private readonly rain = new StickRain();
  private readonly skins = [makeSkinUniforms(1), makeSkinUniforms(3)];
  private readonly blob = radialTexture([[0, 'rgba(0,0,0,.85)'], [0.35, 'rgba(0,0,0,.5)'], [1, 'rgba(0,0,0,0)']]);
  private composer: EffectComposer | null = null;
  private tier: Tier = TIERS.high;
  private readonly governor: Governor;

  private w = 1;
  private h = 1;
  private raf = 0;
  private last = 0;
  private time = 0;
  private readonly resize: ResizeObserver;

  private events: StageEvents = { onPick() {}, onDrop() {} };
  private settings: StageSettings = { quality: 'auto', motion: true, turnView: false, tones: [1, 3], angle: 'classic' };
  private insets: Record<View, Insets>;
  private view: View = 'menu';
  private winner: Player | null = null;
  private logoEl: HTMLElement | null = null;
  private logoSpot: { x: number; y: number; w: number } | null = null;
  private readonly anchors: (HTMLElement | null)[] = [null, null, null, null];

  private shot: Shot = { az: 0, el: 0.4, dist: 14, x: 0, y: 0, z: 0, ox: 0, oy: 0 };
  /** Offsets layered on top of the current shot. */
  private readonly rig = { push: 0, flip: 0, lean: 0, shake: 0, energy: 0 };
  private readonly focus = new THREE.Vector3();
  private readonly pointer = { x: 0, y: 0, sx: 0, sy: 0 };
  private readonly timelines = new Set<gsap.core.Timeline>();
  private attractAt = 0;
  private readonly seated: [boolean, boolean] = [true, true];

  private turn: Player | null = null;
  private hints: Hints = { selectable: [], selected: null };
  private hover: HandId | null = null;
  private focused: HandId | null = null;
  private press: { id: number; hand: HandId | null; x: number; y: number; moved: boolean } | null = null;
  private readonly ray = new THREE.Raycaster();
  private readonly ndc = new THREE.Vector2(9, 9);
  private rayDirty = false;
  private readonly tmp = new THREE.Vector3();
  private readonly table = new THREE.Plane(new THREE.Vector3(0, 1, 0), -0.4);

  private constructor(
    private readonly host: HTMLElement,
    private readonly overlay: HTMLElement,
    private readonly renderer: THREE.WebGLRenderer,
    private readonly mirror: TableMirror,
    private readonly room: Room,
    private readonly kit: HandKit,
    private readonly env: THREE.WebGLRenderTarget,
  ) {
    const zero = { top: 0, right: 0, bottom: 0, left: 0 };
    this.insets = { menu: zero, setup: zero, versus: zero, game: zero, win: zero };
    const { scene, camera } = this;
    scene.background = new THREE.Color(0x030207);
    scene.environment = env.texture;
    scene.environmentIntensity = 0.5;
    camera.layers.enable(TABLE_LAYER);
    scene.add(camera, room.group, this.sparks.mesh, this.impacts.group, this.dust.points, this.rain.mesh);
    camera.add(this.logo.group);

    const blobGeo = new THREE.PlaneGeometry(2.4, 2.9).rotateX(-Math.PI / 2);
    HANDS.forEach((id) => {
      const p = playerOf(id);
      const hand = new Hand(kit, this.skins[p], p ? BLUE : VIOLET, sideOf(id) ? 'right' : 'left', id + 1);
      hand.root.position.copy(SPOTS[id]);
      hand.root.rotation.y = p ? Math.PI : 0;
      hand.pose.y = HOVER;
      this.hands.push(hand);
      const shade = new THREE.Mesh(blobGeo, new THREE.MeshBasicMaterial({ map: this.blob, transparent: true, depthWrite: false, opacity: 0.5 }));
      shade.layers.set(TABLE_LAYER);
      shade.position.y = 0.009;
      this.shadows.push(shade);
      scene.add(hand.root, shade);
    });

    this.governor = new Governor(isSoftware(renderer.getContext()), (t, scale) => this.applyTier(t, scale));
    this.resize = new ResizeObserver(() => this.layout());
    this.resize.observe(host);
    this.listen();
    this.layout();
    this.governor.set('auto');
  }

  static async create(host: HTMLElement, overlay: HTMLElement): Promise<Stage> {
    const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.02;
    const el = renderer.domElement;
    el.className = 'stage-canvas';
    el.setAttribute('aria-hidden', 'true');
    const env = studioEnvironment(renderer);
    const aniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    const mirror = new TableMirror();
    const [asset, room] = await Promise.all([loadHandAsset(aniso), buildRoom(mirror, SPOTS, aniso)]);
    const stage = new Stage(host, overlay, renderer, mirror, room, new HandKit(asset), env);
    // compile everything behind the loading screen, so the first strike does not stutter
    await renderer.compileAsync(stage.scene, stage.camera);
    host.append(el);
    stage.last = performance.now();
    stage.loop();
    if (import.meta.env.DEV) Object.assign(window, { __stage: stage, __gsap: gsap });
    return stage;
  }

  /* ------------------------------------------------ set-up from the interface */

  bind(events: StageEvents) {
    this.events = events;
  }

  configure(s: StageSettings) {
    const turned = s.angle !== this.settings.angle;
    this.settings = s;
    s.tones.forEach((t, i) => applyTone(this.skins[i], t));
    this.governor.set(s.quality);
    if (!s.motion) this.rig.shake = 0;
    this.applyFlip();
    if (turned && this.view === 'game') this.reframe(0.8);
  }

  setInsets(view: View, i: Insets) {
    const o = this.insets[view];
    if (o.top === i.top && o.right === i.right && o.bottom === i.bottom && o.left === i.left) return;
    this.insets[view] = i;
    if (view !== this.view) return;
    // a page may resize the frame right after the camera has set off towards it
    this.reframe(gsap.isTweening(this.shot) ? 1.1 : view === 'win' ? 0.6 : 0);
  }

  setLogo(el: HTMLElement | null) {
    this.logoEl = el;
    if (el) this.placeLogo();
  }

  anchor(hand: HandId, el: HTMLElement | null) {
    this.anchors[hand] = el;
  }

  private applyTier(tier: Tier, scale: number) {
    this.tier = tier;
    const dpr = Math.min(window.devicePixelRatio || 1, tier.dpr) * scale;
    this.renderer.setPixelRatio(dpr);
    this.mirror.enabled = tier.mirror > 0;
    const key = this.room.key;
    if (key.shadow.mapSize.x !== tier.shadow) {
      key.shadow.mapSize.set(tier.shadow, tier.shadow);
      key.shadow.map?.dispose();
      key.shadow.map = null;
    }
    this.composer?.dispose();
    this.composer = null;
    if (tier.bloom) {
      const target = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: tier.samples });
      const c = new EffectComposer(this.renderer, target);
      c.addPass(new RenderPass(this.scene, this.camera));
      c.addPass(new UnrealBloomPass(new THREE.Vector2(256, 256), 0.34, 0.55, 0.95));
      c.addPass(new OutputPass());
      this.composer = c;
    }
    this.size();
  }

  private size() {
    const { w, h } = this;
    const dpr = this.renderer.getPixelRatio();
    this.renderer.setSize(w, h);
    this.composer?.setPixelRatio(dpr);
    this.composer?.setSize(w, h);
    if (this.tier.mirror) this.mirror.setSize(w * dpr * this.tier.mirror, h * dpr * this.tier.mirror);
  }

  private layout() {
    const w = Math.max(1, this.host.clientWidth);
    const h = Math.max(1, this.host.clientHeight);
    if (w === this.w && h === this.h) return;
    this.w = w;
    this.h = h;
    this.camera.aspect = w / h;
    this.size();
    this.reframe(0);
  }

  /* ------------------------------------------------ camera */

  /** Finds the closest camera that keeps every point inside the part of the screen the interface leaves free. */
  private fit(points: THREE.Vector3[], az: number, el: number, i: Insets): Shot {
    const f = this.h / 2 / Math.tan((FOV * DEG) / 2);
    const hw = Math.max(60, (this.w - i.left - i.right) / 2);
    const hh = Math.max(60, (this.h - i.top - i.bottom) / 2);
    const back = new THREE.Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el));
    const right = new THREE.Vector3(Math.cos(az), 0, -Math.sin(az));
    const up = new THREE.Vector3().crossVectors(back, right);
    const target = new THREE.Vector3(0, 0.3, 0);
    let dist = 12;
    const d = new THREE.Vector3();
    for (let n = 0; n < 10; n++) {
      dist = 0;
      const local = points.map((p) => {
        d.subVectors(p, target);
        const q = { x: d.dot(right), y: d.dot(up), z: -d.dot(back) };
        dist = Math.max(dist, (f * Math.abs(q.x)) / hw - q.z, (f * Math.abs(q.y)) / hh - q.z);
        return q;
      });
      const xs = local.map((q) => q.x / (dist + q.z));
      const ys = local.map((q) => q.y / (dist + q.z));
      target.addScaledVector(right, ((Math.min(...xs) + Math.max(...xs)) / 2) * dist * 0.9);
      target.addScaledVector(up, ((Math.min(...ys) + Math.max(...ys)) / 2) * dist * 0.9);
    }
    return { az, el, dist, x: target.x, y: target.y, z: target.z, ox: (i.left - i.right) / 2, oy: (i.top - i.bottom) / 2 };
  }

  private compose(view: View): Shot {
    const i = this.insets[view];
    const aspect = (this.w - i.left - i.right) / Math.max(1, this.h - i.top - i.bottom);
    const tall = THREE.MathUtils.clamp((1.35 - aspect) / 0.65, 0, 1);
    if (view === 'menu') return this.fit(corners(1.75, 0, 1.1, -2.7, 2.5), -0.62, 0.3 + tall * 0.1, i);
    if (view === 'versus') {
      // from the side when there is width for it, over your shoulder on a phone
      return tall > 0.5 ? this.fit(corners(1.7, 0, 1, -2.7, 2.6), 0, 0.62, i) : this.fit(corners(1.5, 0, 1.1, -2.9, 2.9), Math.PI / 2, 0.2, i);
    }
    if (view === 'setup') return this.fit(corners(1.7, 0, 1, -2.7, 2.5), 0.5, 0.52, i);
    if (view === 'win') {
      const z = this.winner === null ? 0 : this.winner ? -1 : 1;
      return this.fit(corners(1.9, 0.1, 3.5, z * 1.9 - 0.6, z * 1.9 + 0.6), z > 0 ? 0.42 : -0.34, 0.34, i);
    }
    return this.fit([...corners(1.72, 0.2, 0.9, -1.9, 1.9), ...corners(1.4, 0.8, 0.8, -Z - TAG[1], Z + TAG[0])], 0, ELEVATION[this.settings.angle] + tall * 0.17, i);
  }

  private reframe(duration: number, ease = 'power3.inOut') {
    const to = this.compose(this.view);
    gsap.killTweensOf(this.shot);
    if (duration && this.settings.motion) gsap.to(this.shot, { ...to, duration, ease });
    else Object.assign(this.shot, to);
    this.placeLogo();
  }

  show(view: View, winner: Player | null = null) {
    const from = this.view;
    this.view = view;
    this.winner = winner;
    const idle = view === 'menu' || view === 'setup' || view === 'versus';
    const [x, y] = view === 'versus' && Math.abs(this.compose(view).az) > 1 ? [0, -1] : [1, 0];
    gsap.to(this.room.axis.value, { x, y, duration: 1.1, ease: 'power2.inOut', overwrite: true });
    if (idle && (from === 'game' || from === 'win')) this.relax();
    if (view === 'menu') this.logo.assemble(() => sound.play('land'));
    else if (from === 'menu') this.logo.scatter();
    if (view !== 'win') gsap.to(this.rig, { push: 0, duration: 0.5, overwrite: 'auto' });
    this.applyFlip();
    this.reframe(from === view ? 0 : view === 'game' ? 1.5 : 1.25);
  }

  /** Clears the table after a match and lets the hands go back to counting. */
  private relax() {
    this.timelines.forEach((t) => t.kill());
    this.timelines.clear();
    this.rain.clear();
    this.setHints({ selectable: [], selected: null });
    this.setTurn(null);
    this.attractAt = this.time + 1.2;
    this.hands.forEach((h, i) => {
      h.killTweens();
      const here = this.seated[playerOf(i as HandId)];
      this.track(h.fingersTo(here ? (i % 4) + 1 : 0));
      gsap.to(h.look, { out: here ? 0 : 1, cuff: here ? 1 : 0, duration: 0.4 });
      this.settle(h, 0.7);
    });
  }

  seat(p: Player, taken: boolean) {
    if (this.seated[p] === taken) return;
    this.seated[p] = taken;
    if (this.view === 'game' || this.view === 'win') return;
    const pair = [this.hands[p * 2], this.hands[p * 2 + 1]];
    pair.forEach((h, i) => {
      h.killTweens();
      this.track(h.fingersTo(taken ? i + 1 : 0, { stagger: 0.05 }));
      gsap.to(h.look, { out: taken ? 0 : 1, cuff: taken ? 1 : 0, duration: 0.5 });
      this.settle(h, 0.55);
      if (taken) this.sparks.emit({ at: h.point(0.1, 0.2, -0.3), color: h.color, count: 70, speed: 2.4, lift: 4, gravity: -1, life: 1.3, spread: 0.4, trail: 0.05 });
    });
    this.attractAt = this.time + 1.3;
    if (taken) this.jolt(0, 0.9);
  }

  private applyFlip() {
    const flip = this.settings.turnView && this.view === 'game' && this.turn === 1 ? Math.PI : 0;
    if (Math.abs(this.rig.flip - flip) < 0.001 && !gsap.isTweening(this.rig)) return;
    gsap.to(this.rig, { flip, duration: this.settings.motion ? 1.05 : 0.01, ease: 'power2.inOut', overwrite: 'auto' });
  }

  private updateCamera(dt: number) {
    const { shot: s, rig, pointer: p, camera } = this;
    const motion = this.settings.motion ? 1 : 0;
    p.sx += (p.x - p.sx) * Math.min(1, dt * 3.2);
    p.sy += (p.y - p.sy) * Math.min(1, dt * 3.2);
    const calm = this.view === 'game' ? 0.45 : 1;
    const drift = this.view === 'game' ? 0 : Math.sin(this.time * 0.16) * 0.07 * motion;
    const az = s.az + rig.flip + rig.lean * motion + (drift + p.sx * 0.06 * calm) * motion;
    const el = THREE.MathUtils.clamp(s.el + (-p.sy * 0.035 * calm + Math.sin(this.time * 0.21) * 0.008) * motion, 0.12, 1.5);
    const push = rig.push * motion;
    const dist = s.dist * (1 - 0.13 * push);
    const c = Math.cos(rig.flip);
    const sn = Math.sin(rig.flip);
    const t = this.tmp.set(s.x * c + s.z * sn, s.y, s.z * c - s.x * sn).lerp(this.focus, push * 0.3);
    if (rig.shake > 0.0005) {
      const k = rig.shake * motion;
      t.x += Math.sin(this.time * 71) * k;
      t.y += Math.sin(this.time * 83 + 1) * k * 0.7;
      rig.shake *= Math.exp(-dt * 7);
    }
    camera.position.set(t.x + Math.sin(az) * Math.cos(el) * dist, t.y + Math.sin(el) * dist, t.z + Math.cos(az) * Math.cos(el) * dist);
    camera.lookAt(t);
    camera.setViewOffset(this.w, this.h, -s.ox, -s.oy, this.w, this.h);
    camera.updateMatrixWorld();
  }

  /** Remembers where the menu wants the logo: over the empty heading it reserves for it. */
  private placeLogo() {
    if (!this.logoEl) return;
    const r = this.logoEl.getBoundingClientRect();
    const o = this.host.getBoundingClientRect();
    if (r.width) this.logoSpot = { x: r.left - o.left + r.width / 2, y: r.top - o.top + r.height / 2, w: r.width };
  }

  /** The logo rides on the camera, tilting a little with the pointer. */
  private updateLogo() {
    const g = this.logo.group;
    const spot = this.logoSpot;
    if (!g.visible || !spot) return;
    const depth = 7;
    const perPixel = depth / (this.h / 2 / Math.tan((FOV * DEG) / 2));
    g.position.set((spot.x - this.w / 2 - this.shot.ox) * perPixel, -(spot.y - this.h / 2 - this.shot.oy) * perPixel, -depth);
    g.scale.setScalar((spot.w * perPixel) / this.logo.width);
    const m = this.settings.motion ? 1 : 0;
    g.rotation.set(-0.04 + (this.pointer.sy * 0.08 + Math.sin(this.time * 0.5) * 0.012) * m, 0.07 + (this.pointer.sx * 0.12 + Math.sin(this.time * 0.37) * 0.03) * m, 0);
  }

  /* ------------------------------------------------ game state on the table */

  private track(tl: gsap.core.Timeline) {
    this.timelines.add(tl);
    tl.eventCallback('onComplete', () => void this.timelines.delete(tl));
    return tl;
  }

  /** Runs a timeline and resolves when it ends. Never settles if the match is reset midway. */
  private finish(tl: gsap.core.Timeline) {
    return new Promise<void>((done) => {
      this.timelines.add(tl);
      tl.eventCallback('onComplete', () => {
        this.timelines.delete(tl);
        done();
      });
    });
  }

  private restY(h: Hand) {
    if (h.look.out > 0.5 || h.count === 0) return FIST;
    if (this.turn === null) return HOVER;
    return playerOf(this.hands.indexOf(h) as HandId) === this.turn ? HOVER + 0.07 : HOVER - 0.07;
  }

  private settle(h: Hand, duration = 0.5) {
    gsap.to(h.pose, { x: 0, y: this.restY(h), z: 0, pitch: 0, yaw: 0, roll: 0, bend: 0, turn: 0, tap: 0, sway: 1, duration, ease: 'power2.inOut', overwrite: true });
  }

  reset(board: Board['hands']) {
    this.timelines.forEach((t) => t.kill());
    this.timelines.clear();
    this.rain.clear();
    this.turn = null;
    this.hints = { selectable: [], selected: null };
    gsap.killTweensOf([this.rig, this.room.side]);
    gsap.to(this.rig, { push: 0, lean: 0, energy: 0, duration: 0.4 });
    HANDS.forEach((id) => {
      const h = this.hands[id];
      const n = board[playerOf(id)][sideOf(id)];
      h.killTweens();
      if (h.count !== n) this.track(h.fingersTo(n, { stagger: 0.05 }));
      gsap.to(h.look, { out: n ? 0 : 1, cuff: 1, duration: 0.35 });
      this.settle(h, 0.55);
    });
  }

  setTurn(p: Player | null) {
    this.turn = p;
    const d = 0.7;
    gsap.to(this.room.side, { value: p === null ? 0.5 : p, duration: d, ease: 'power2.inOut', overwrite: true });
    this.applyFlip();
    if (p !== null && !this.settings.turnView) gsap.to(this.rig, { lean: p ? -0.035 : 0.035, duration: 1.1, ease: 'power2.inOut' });
    else gsap.to(this.rig, { lean: 0, duration: 0.8 });
    HANDS.forEach((id) => {
      const h = this.hands[id];
      gsap.to(h.look, { cuff: p === null || playerOf(id) === p ? 1 : 0.35, duration: d });
      gsap.to(h.pose, { y: this.restY(h), duration: d, ease: 'power2.inOut' });
    });
  }

  setHints(h: Hints) {
    this.hints = h;
  }

  setFocus(h: HandId | null) {
    this.focused = h;
  }

  private jolt(amount: number, energy: number) {
    if (this.settings.motion) this.rig.shake = amount;
    gsap.fromTo(this.rig, { energy }, { energy: 0, duration: 0.7, ease: 'power2.out' });
  }

  async strike({ from, to, sum, after }: Strike, onImpact: () => void) {
    const a = this.hands[from];
    const b = this.hands[to];
    const out = after === 0;
    const over = !out && sum > 5;
    this.scene.updateMatrixWorld(true);
    const contact = b.point(0.1, 0.6, -0.34);
    const pitch = -15;
    const tip = new THREE.Vector3(a.side === 'left' ? -0.03 : 0.03, 0.3, -1.24).applyEuler(new THREE.Euler(pitch * DEG, 0, 0));
    const reach = a.root.worldToLocal(contact.clone()).sub(tip);
    const restA = this.restY(a);
    const restB = this.restY(b);
    this.focus.copy(contact);

    const tl = gsap.timeline();
    // wind up, strike, spring back
    tl.to(this.rig, { push: 1, duration: 0.5, ease: 'power2.inOut' }, 0);
    tl.to(a.pose, { y: restA + 0.72, z: 0.34, pitch: 13, bend: 8, sway: 0, duration: 0.3, ease: 'power2.out' }, 0);
    tl.call(() => sound.play('whoosh'), undefined, 0.22);
    tl.to(a.pose, { x: reach.x, y: reach.y, z: reach.z, pitch, bend: -4, duration: 0.19, ease: 'power3.in' }, 0.31);
    tl.call(
      () => {
        onImpact();
        sound.play('hit');
        this.sparks.emit({ at: contact, color: a.color, count: out ? 80 : 56, speed: out ? 6 : 4.6, lift: 2.2 });
        this.impacts.hit(contact, a.color, out ? 1.3 : 1);
        this.jolt(out ? 0.07 : 0.045, 0.5);
      },
      undefined,
      0.5,
    );
    tl.fromTo(a.pose, { tap: 1 }, { tap: 0, duration: 0.34, ease: 'power2.out', immediateRender: false }, 0.5);
    tl.to(b.pose, { y: restB - 0.15, z: 0.24, pitch: -6, sway: 0, duration: 0.08, ease: 'power2.out' }, 0.5);
    tl.to(b.pose, { y: restB, z: 0, pitch: 0, sway: 1, duration: 0.6, ease: 'elastic.out(1, 0.6)' }, 0.59);
    tl.to(a.pose, { x: 0, y: restA, z: 0, pitch: 0, bend: 0, sway: 1, duration: 0.55, ease: 'power3.inOut' }, 0.64);

    const fingers = (n: number, at: number, o?: Parameters<Hand['fingersTo']>[1]) => tl.call(() => void this.track(b.fingersTo(n, o)), undefined, at);
    const plucks = (first: number, last: number, at: number) => {
      for (let i = first; i < last; i++) tl.call(() => sound.play('finger', i), undefined, at + (i - first) * 0.085);
    };
    let end = 1.2;
    if (out || over) {
      // the hand fills up to five before it gives way
      const start = b.count;
      fingers(5, 0.56, { duration: 0.24, stagger: 0.05 });
      plucks(start, 5, 0.6);
      const full = 0.98;
      if (over) {
        tl.call(
          () => {
            sound.play('overflow');
            this.sparks.emit({ at: b.point(0.1, 0.4, -0.8), color: b.color, count: 34, speed: 2.4, lift: 2, gravity: 3 });
          },
          undefined,
          full,
        );
        fingers(0, full, { duration: 0.2, stagger: 0.025 });
        fingers(after, full + 0.3, { stagger: 0.08 });
        plucks(0, after, full + 0.36);
        end = full + 0.72;
      } else {
        fingers(0, full, { duration: 0.13, stagger: 0.012 });
        tl.to(b.look, { out: 1, duration: 0.35, ease: 'power2.out' }, full + 0.06);
        tl.to(b.pose, { y: FIST, z: 0.1, pitch: 0, sway: 0, duration: 0.2, ease: 'power3.in' }, full + 0.04);
        tl.call(
          () => {
            const at = b.point(0.1, 0.1, -0.1);
            sound.play('knockout');
            this.sparks.emit({ at, color: b.color, count: 110, speed: 7, lift: 3.2, life: 1.1, trail: 0.06 });
            this.sparks.emit({ at, color: new THREE.Color(0.9, 0.9, 1), count: 40, speed: 2.2, lift: 0.6, life: 1.5, gravity: 0.7, size: 0.035, trail: 0.02 });
            this.impacts.hit(at, b.color, 1.8);
            this.jolt(0.12, 1);
          },
          undefined,
          full + 0.23,
        );
        end = full + 0.85;
      }
    } else {
      fingers(after, 0.58);
      plucks(b.count, after, 0.64);
    }
    tl.to(this.rig, { push: 0, duration: 0.6, ease: 'power2.inOut' }, end - 0.3);
    tl.to({}, { duration: 0.01 }, end);
    // hand back control as soon as the outcome is readable; the camera finishes settling behind the next turn
    await this.finish(tl);
  }

  async split({ player, before, after }: SplitPlay, onKnock: () => void) {
    const l = this.hands[player * 2];
    const r = this.hands[player * 2 + 1];
    const pair = [l, r];
    const middle = new THREE.Vector3(0, 0.95, player ? -Z + 0.3 : Z - 0.3);
    this.focus.copy(middle);
    const tl = gsap.timeline();
    tl.to(this.rig, { push: 0.75, duration: 0.45, ease: 'power2.inOut' }, 0);
    const meet = (x: number, at: number, duration: number, ease: string) =>
      pair.forEach((h, i) => tl.to(h.pose, { x: i ? -x : x, y: 0.86, z: -0.12, roll: i ? -26 : 26, yaw: i ? 9 : -9, pitch: 7, sway: 0, duration, ease }, at));
    meet(0.66, 0, 0.36, 'power2.in');
    const knock = (power: number) => {
      sound.play('split');
      this.sparks.emit({ at: middle, color: l.color, count: 18 + power * 30, speed: 2.6 + power * 2, lift: 1.6, gravity: 5 });
      this.impacts.hit(middle, l.color, 0.5 + power * 0.5);
      this.jolt(0.02 + 0.02 * power, 0.25);
    };
    tl.call(() => knock(0.2), undefined, 0.36);
    meet(0.42, 0.37, 0.13, 'power2.out');
    meet(0.68, 0.5, 0.12, 'power2.in');
    tl.call(
      () => {
        knock(1);
        onKnock();
        pair.forEach((h, i) => {
          const [was, now] = [before[i], after[i]];
          this.track(h.fingersTo(now));
          if (!was && now) {
            gsap.to(h.look, { out: 0, duration: 0.4 });
            sound.play('revive');
            this.sparks.emit({ at: h.point(0.1, 0.2, -0.3), color: h.color, count: 60, speed: 1.6, lift: 4, gravity: -1.5, life: 1.2, spread: 0.35, trail: 0.05 });
          } else if (now > was) for (let k = was; k < now; k++) gsap.delayedCall(0.1 + (k - was) * 0.08, () => sound.play('finger', k));
        });
      },
      undefined,
      0.63,
    );
    meet(0.5, 0.64, 0.28, 'power2.out');
    pair.forEach((h, i) => {
      const y = after[i] ? HOVER : FIST;
      tl.to(h.pose, { x: 0, y, z: 0, roll: 0, yaw: 0, pitch: 0, sway: 1, duration: 0.5, ease: after[i] ? 'power2.inOut' : 'power2.in' }, 1);
      if (!after[i]) tl.to(h.look, { out: 1, duration: 0.4 }, 1.05);
    });
    tl.to(this.rig, { push: 0, duration: 0.6, ease: 'power2.inOut' }, 1);
    await this.finish(tl);
  }

  async celebrate(winner: Player | null) {
    this.setHints({ selectable: [], selected: null });
    if (winner === null) {
      sound.play('draw');
      this.setTurn(null);
      await this.finish(gsap.timeline().to({}, { duration: 0.7 }));
      return;
    }
    this.turn = winner;
    gsap.to(this.room.side, { value: winner, duration: 0.8, overwrite: true });
    this.show('win', winner);
    const tl = gsap.timeline();
    const color = new THREE.Color(winner ? BLUE : VIOLET);
    this.hands.forEach((h, i) => {
      if (playerOf(i as HandId) !== winner || h.look.out > 0.5) return;
      const s = i % 2 ? 1 : -1;
      gsap.killTweensOf(h.pose);
      tl.to(h.pose, { x: s * 0.12, y: 2.15, z: 0.15, pitch: 60, yaw: s * -6, bend: -6, sway: 1, duration: 0.8, ease: 'back.out(1.5)' }, 0.25 + (i % 2) * 0.09);
      tl.call(() => void this.track(h.fingersTo(5, { stagger: 0.06 })), undefined, 0.4);
      this.track(gsap.timeline({ delay: 1.15 }).fromTo(h.pose, { roll: -7 * s }, { roll: 9 * s, duration: 0.42, yoyo: true, repeat: 13, ease: 'sine.inOut' }));
    });
    tl.call(
      () => {
        this.rain.drop(color, winner ? -Z : Z);
        for (const x of [-X, X]) this.sparks.emit({ at: new THREE.Vector3(x, 2.6, winner ? -Z : Z), color, count: 90, speed: 5, lift: 3, life: 1.5, gravity: 4 });
        this.jolt(0, 0.8);
      },
      undefined,
      0.5,
    );
    tl.to({}, { duration: 0.01 }, 1.9);
    await this.finish(tl);
  }

  float(hand: HandId, text: string, by: Player) {
    const p = this.toScreen(this.hands[hand].point(0.1, 0.9, -0.5));
    const el = document.createElement('span');
    el.className = 'float-score';
    el.dataset.player = String(by);
    el.textContent = text;
    this.overlay.append(el);
    gsap
      .timeline({ onComplete: () => el.remove() })
      .fromTo(el, { x: p.x, y: p.y, xPercent: -50, yPercent: -50, scale: 0.6, opacity: 0 }, { y: p.y - 34, scale: 1, opacity: 1, duration: 0.22, ease: 'back.out(2)' })
      .to(el, { y: p.y - 74, opacity: 0, duration: 0.6, ease: 'power1.in' }, 0.62);
  }

  emote(p: Player, symbol: string) {
    const from = this.toScreen(new THREE.Vector3(0, 0.9, p ? -Z : Z));
    for (let i = 0; i < 3; i++) {
      const el = document.createElement('span');
      el.className = 'emote';
      el.textContent = symbol;
      this.overlay.append(el);
      const x = from.x + (i - 1) * 74;
      const size = i === 1 ? 1.25 : 0.8;
      const at = [0.12, 0, 0.2][i];
      gsap
        .timeline({ onComplete: () => el.remove() })
        .fromTo(el, { x, y: from.y + 20, xPercent: -50, yPercent: -50, scale: 0, rotation: -14 }, { y: from.y - 30, scale: size, rotation: 0, duration: 0.4, ease: 'back.out(2.4)' }, at)
        .to(el, { y: from.y - 150 - i * 14, x: x + (i - 1) * 18, duration: 1.5, ease: 'power1.out' }, at + 0.4)
        .to(el, { opacity: 0, duration: 0.5 }, at + 1.4);
    }
  }

  /* ------------------------------------------------ pointer */

  private readonly onMove = (e: PointerEvent) => {
    const r = this.host.getBoundingClientRect();
    this.ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -(((e.clientY - r.top) / r.height) * 2 - 1));
    this.rayDirty = true;
    if (e.pointerType !== 'touch') {
      this.pointer.x = this.ndc.x;
      this.pointer.y = -this.ndc.y;
    }
    if (this.press && Math.hypot(e.clientX - this.press.x, e.clientY - this.press.y) > 12) this.press.moved = true;
  };

  private readonly onDown = (e: PointerEvent) => {
    if (e.button) return;
    this.onMove(e);
    const hand = this.pick();
    this.press = { id: e.pointerId, hand, x: e.clientX, y: e.clientY, moved: false };
    if (hand !== null) this.renderer.domElement.setPointerCapture(e.pointerId);
  };

  private readonly onUp = (e: PointerEvent) => {
    const p = this.press;
    if (!p || p.id !== e.pointerId) return;
    this.onMove(e);
    this.press = null;
    const hand = this.pick();
    if (e.pointerType === 'touch') this.hover = null;
    if (p.hand === null || hand === null) return;
    if (hand === p.hand) this.events.onPick(hand);
    else if (p.moved) this.events.onDrop(p.hand, hand);
  };

  private readonly onLeave = () => {
    this.press = null;
    this.hover = null;
    this.ndc.set(9, 9);
    this.pointer.x = this.pointer.y = 0;
  };

  private listen() {
    const el = this.renderer.domElement;
    el.addEventListener('pointermove', this.onMove);
    el.addEventListener('pointerdown', this.onDown);
    el.addEventListener('pointerup', this.onUp);
    el.addEventListener('pointercancel', this.onLeave);
    el.addEventListener('pointerleave', this.onLeave);
  }

  private pick(): HandId | null {
    this.ray.setFromCamera(this.ndc, this.camera);
    let best: HandId | null = null;
    let near = Infinity;
    HANDS.forEach((id) => {
      const hit = this.ray.intersectObject(this.hands[id].proxy, false)[0];
      if (hit && hit.distance < near) {
        near = hit.distance;
        best = id;
      }
    });
    return best;
  }

  private toScreen(p: THREE.Vector3) {
    const v = this.tmp.copy(p).project(this.camera);
    return { x: (v.x * 0.5 + 0.5) * this.w, y: (-v.y * 0.5 + 0.5) * this.h };
  }

  /* ------------------------------------------------ frame */

  /** On the menu the hands count to four and back on their own. */
  private attract() {
    if (this.view !== 'menu' && this.view !== 'setup' && this.view !== 'versus') return;
    if (this.time < this.attractAt) return;
    this.attractAt = this.time + 0.75;
    const i = Math.floor(this.time / 0.75) % 4;
    const id = [0, 2, 1, 3][i] as HandId;
    if (!this.seated[playerOf(id)]) return;
    const h = this.hands[id];
    this.track(h.fingersTo((h.count % 4) + 1, { duration: 0.5 }));
  }

  private readonly loop = () => {
    this.raf = requestAnimationFrame(this.loop);
    const now = performance.now();
    const ms = now - this.last;
    this.last = now;
    this.governor.tick(ms);
    const dt = Math.min(ms / 1000, 0.1);
    this.time += dt;
    this.update(dt);
    this.draw();
  };

  private update(dt: number) {
    const t = this.time;
    this.attract();

    if (this.rayDirty) {
      this.rayDirty = false;
      const h = this.pick();
      if (h !== this.hover) {
        this.hover = h;
        if (h !== null && this.hints.selectable.includes(h)) sound.play('hover');
      }
      const drag = this.press?.moved && this.press.hand !== null && this.hints.selectable.includes(this.press.hand);
      this.renderer.domElement.style.cursor = drag ? 'grabbing' : h !== null && this.hints.selectable.includes(h) ? 'pointer' : '';
    }

    const follow = Math.min(1, dt * 11);
    const pulse = 0.5 + 0.5 * Math.sin(t * 4.2);
    HANDS.forEach((id) => {
      const h = this.hands[id];
      const can = this.hints.selectable.includes(id);
      const picked = this.hints.selected === id;
      const near = can && (this.hover === id || this.focused === id);
      const line = picked ? 1 : near ? 0.92 : can ? 0.42 + pulse * 0.16 : 0;
      h.look.line += (line - h.look.line) * follow;
      h.look.glow += ((picked ? 0.8 : near ? 0.62 : can ? 0.22 + pulse * 0.1 : 0) - h.look.glow) * follow;
      let nx = 0;
      let nz = 0;
      if (this.press?.moved && this.press.hand === id && can) {
        this.ray.setFromCamera(this.ndc, this.camera);
        if (this.ray.ray.intersectPlane(this.table, this.tmp)) {
          h.root.worldToLocal(this.tmp);
          nx = THREE.MathUtils.clamp(this.tmp.x * 0.42, -1, 1);
          nz = THREE.MathUtils.clamp((this.tmp.z + 0.5) * 0.42, -1.3, 0.3);
        }
      }
      h.ease.lift += ((picked ? 0.26 : near ? 0.1 : 0) - h.ease.lift) * follow;
      h.ease.x += (nx - h.ease.x) * follow;
      h.ease.z += (nz - h.ease.z) * follow;
      h.update(t);

      const pad = this.room.pads[id].material;
      pad.opacity += ((picked ? 1 : near ? 0.85 : can ? 0.35 + pulse * 0.2 : 0) - pad.opacity) * follow;
      h.body.getWorldPosition(this.tmp);
      const s = this.shadows[id];
      s.position.x = this.tmp.x;
      s.position.z = this.tmp.z + (id < 2 ? -0.25 : 0.25);
      s.material.opacity = THREE.MathUtils.clamp(0.75 - this.tmp.y * 0.6, 0, 0.62);
    });

    this.sparks.update(t);
    this.dust.update(t, this.h * this.renderer.getPixelRatio() * 1.8);
    this.rain.update(dt);
    this.logo.update();
    this.updateLogo();
    this.room.update(t, this.rig.energy);
    this.updateCamera(dt);
    this.scene.updateMatrixWorld();

    this.anchors.forEach((el, id) => {
      if (!el) return;
      const p = this.toScreen(this.hands[id].point(0.1, 0.62, TAG[(id < 2) === Math.cos(this.rig.flip) > 0 ? 0 : 1]));
      el.style.transform = `translate3d(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px, 0) translate(-50%, -50%)`;
    });
  }

  private draw() {
    this.mirror.render(this.renderer, this.scene, this.camera);
    if (this.composer) this.composer.render();
    else this.renderer.render(this.scene, this.camera);
  }

  dispose() {
    cancelAnimationFrame(this.raf);
    this.resize.disconnect();
    this.timelines.forEach((t) => t.kill());
    gsap.killTweensOf([this.rig, this.shot, this.room.side]);
    this.hands.forEach((h) => h.dispose());
    this.shadows.forEach((s) => s.material.dispose());
    this.shadows[0]?.geometry.dispose();
    [this.sparks, this.impacts, this.dust, this.logo, this.rain, this.room, this.kit, this.mirror, this.env, this.blob].forEach((d) => d.dispose());
    this.composer?.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
