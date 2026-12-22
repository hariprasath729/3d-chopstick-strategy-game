/**
 * Every sound is synthesised, so the game ships no audio files.
 * The palette is wood and plucked strings: chopstick clacks, a koto-like pluck, a low drum.
 */
export type Cue = 'click' | 'hover' | 'select' | 'deny' | 'whoosh' | 'hit' | 'finger' | 'overflow' | 'knockout' | 'revive' | 'split' | 'win' | 'lose' | 'draw' | 'tick' | 'land' | 'found' | 'message';

// hirajoshi on D: D E F A Bb
const SCALE = [0, 2, 3, 7, 8];
const note = (step: number, base = 146.83) => base * 2 ** ((SCALE[((step % 5) + 5) % 5] + 12 * Math.floor(step / 5)) / 12);

export class Sound {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private fx!: GainNode;
  private band!: GainNode;
  private room!: ConvolverNode;
  private noise!: AudioBuffer;
  private readonly strings = new Map<number, AudioBuffer>();
  private timer = 0;
  private step = 0;
  private nextAt = 0;
  private phrase: (number | null)[] = [];
  private fxOn = true;
  private fxVol = 0.8;
  private musicOn = true;
  private musicVol = 0.45;
  private tension = 0;

  /** Browsers only allow audio after a gesture, so call this from the first tap or key. */
  unlock() {
    if (!this.ctx) {
      const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return;
      const c = (this.ctx = new Ctor());
      this.master = c.createGain();
      const squash = c.createDynamicsCompressor();
      squash.threshold.value = -14;
      squash.ratio.value = 5;
      this.master.connect(squash).connect(c.destination);
      this.fx = c.createGain();
      this.band = c.createGain();
      this.fx.connect(this.master);
      this.band.connect(this.master);
      this.noise = c.createBuffer(1, c.sampleRate * 1.5, c.sampleRate);
      const d = this.noise.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      this.room = c.createConvolver();
      const tail = c.createBuffer(2, c.sampleRate * 2.2, c.sampleRate);
      for (let ch = 0; ch < 2; ch++) {
        const t = tail.getChannelData(ch);
        for (let i = 0; i < t.length; i++) t[i] = (Math.random() * 2 - 1) * (1 - i / t.length) ** 3.2;
      }
      this.room.buffer = tail;
      const wet = c.createGain();
      wet.gain.value = 0.3;
      this.room.connect(wet).connect(this.master);
      this.levels(true);
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume();
    if (this.musicOn) this.startMusic();
  }

  setEffects(on: boolean, volume: number) {
    this.fxOn = on;
    this.fxVol = volume;
    this.levels();
  }

  setMusic(on: boolean, volume: number) {
    this.musicOn = on;
    this.musicVol = volume;
    this.levels();
    if (on && this.ctx) this.startMusic();
    if (!on) this.stopMusic();
  }

  /** 0 calm menu, 1 last hands standing. Adds drums and speeds up the melody. */
  setTension(x: number) {
    this.tension = x;
  }

  private levels(now = false) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const k = now ? 0.001 : 0.08;
    this.fx.gain.setTargetAtTime(this.fxOn ? this.fxVol : 0, t, k);
    this.band.gain.setTargetAtTime(this.musicOn ? this.musicVol * 0.75 : 0, t, k * 3);
  }

  /* ---- instruments ---- */

  /** Two sticks knocking together: short bursts through narrow resonators. */
  private clack(at: number, gain: number, pitch = 1, out: AudioNode = this.fx) {
    const c = this.ctx!;
    [[1750, 0.9], [2820, 0.6], [4300, 0.28]].forEach(([f, g]) => {
      const src = c.createBufferSource();
      src.buffer = this.noise;
      const bp = c.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = f * pitch;
      bp.Q.value = 16;
      const v = c.createGain();
      v.gain.setValueAtTime(gain * g * 5, at);
      v.gain.exponentialRampToValueAtTime(0.0008, at + 0.055);
      src.connect(bp).connect(v);
      v.connect(out);
      v.connect(this.room);
      src.start(at, Math.random(), 0.09);
    });
  }

  /** Karplus-Strong string, rendered once per pitch. */
  private string(freq: number) {
    const key = Math.round(freq * 10);
    let buf = this.strings.get(key);
    if (!buf) {
      const c = this.ctx!;
      const n = Math.floor(c.sampleRate * 1.8);
      buf = c.createBuffer(1, n, c.sampleRate);
      const d = buf.getChannelData(0);
      const period = c.sampleRate / freq;
      const len = Math.max(2, Math.floor(period));
      const line = new Float32Array(len + 1);
      let last = 0;
      for (let i = 0; i <= len; i++) {
        last = 0.45 * last + 0.55 * (Math.random() * 2 - 1);
        line[i] = last - (line[Math.max(0, i - Math.floor(len / 7))] ?? 0) * 0.5;
      }
      const decay = 0.5 * 0.9965 ** (220 / freq);
      for (let i = 0, p = 0; i < n; i++) {
        const q = (p + 1) % len;
        d[i] = line[p];
        line[p] = (line[p] + line[q]) * decay;
        p = q;
      }
      this.strings.set(key, buf);
    }
    return buf;
  }

  private pluck(freq: number, at: number, gain: number, out: AudioNode = this.fx, bright = 3600) {
    const c = this.ctx!;
    const src = c.createBufferSource();
    src.buffer = this.string(freq);
    const lp = c.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = bright;
    const v = c.createGain();
    v.gain.setValueAtTime(gain, at);
    src.connect(lp).connect(v);
    v.connect(out);
    v.connect(this.room);
    src.start(at);
  }

  private drum(at: number, from: number, to: number, time: number, gain: number, out: AudioNode = this.fx) {
    const c = this.ctx!;
    const o = c.createOscillator();
    const v = c.createGain();
    o.frequency.setValueAtTime(from, at);
    o.frequency.exponentialRampToValueAtTime(to, at + time * 0.7);
    v.gain.setValueAtTime(0.0001, at);
    v.gain.exponentialRampToValueAtTime(gain, at + 0.004);
    v.gain.exponentialRampToValueAtTime(0.0008, at + time);
    o.connect(v).connect(out);
    o.start(at);
    o.stop(at + time + 0.02);
  }

  private sweep(at: number, time: number, freqs: [number, number, number], gain: number, q = 1.4) {
    const c = this.ctx!;
    const src = c.createBufferSource();
    src.buffer = this.noise;
    const bp = c.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = q;
    bp.frequency.setValueAtTime(freqs[0], at);
    bp.frequency.exponentialRampToValueAtTime(freqs[1], at + time * 0.7);
    bp.frequency.exponentialRampToValueAtTime(freqs[2], at + time);
    const v = c.createGain();
    v.gain.setValueAtTime(0.0001, at);
    v.gain.exponentialRampToValueAtTime(gain, at + time * 0.7);
    v.gain.exponentialRampToValueAtTime(0.0008, at + time);
    src.connect(bp).connect(v).connect(this.fx);
    v.connect(this.room);
    src.start(at, Math.random() * 0.5, time + 0.05);
  }

  /** `n` picks the pitch for cues that climb, such as fingers opening one by one. */
  play(cue: Cue, n = 0) {
    if (!this.ctx || !this.fxOn || this.ctx.state !== 'running') return;
    const t = this.ctx.currentTime + 0.002;
    switch (cue) {
      case 'click':
        this.clack(t, 0.5);
        this.clack(t + 0.035, 0.28, 1.12);
        break;
      case 'hover':
        this.clack(t, 0.09, 1.35);
        break;
      case 'land':
        this.clack(t, 0.14, 0.9 + Math.random() * 0.4);
        break;
      case 'select':
        this.clack(t, 0.3, 1.1);
        this.pluck(note(7), t, 0.3);
        break;
      case 'deny':
        this.drum(t, 150, 95, 0.12, 0.35);
        this.drum(t + 0.1, 130, 80, 0.14, 0.35);
        break;
      case 'whoosh':
        this.sweep(t, 0.26, [320, 2100, 500], 0.4);
        break;
      case 'hit':
        this.drum(t, 190, 46, 0.24, 0.95);
        this.clack(t, 0.9, 0.82);
        this.sweep(t, 0.09, [2400, 900, 300], 0.35, 0.6);
        break;
      case 'finger':
        this.pluck(note(5 + n), t, 0.34);
        this.clack(t, 0.12, 1.2 + n * 0.08);
        break;
      case 'overflow':
        [9, 7, 5].forEach((s, i) => this.pluck(note(s), t + i * 0.055, 0.3));
        break;
      case 'split':
        this.clack(t, 0.75, 0.92);
        this.clack(t + 0.02, 0.5, 1.08);
        this.drum(t, 150, 70, 0.12, 0.4);
        break;
      case 'revive':
        [2, 5, 7, 10, 12].forEach((s, i) => this.pluck(note(s), t + i * 0.065, 0.32));
        this.sweep(t, 0.5, [500, 3200, 4200], 0.09, 3);
        break;
      case 'knockout':
        this.drum(t, 130, 27, 0.95, 1.1);
        this.drum(t + 0.06, 74, 24, 0.8, 0.7);
        this.sweep(t, 0.4, [3400, 500, 90], 0.6, 0.5);
        this.clack(t, 1, 0.6);
        this.pluck(note(-3), t + 0.02, 0.5, this.fx, 1400);
        break;
      case 'win':
        [0, 2, 4, 5, 7, 9, 10].forEach((s, i) => this.pluck(note(s + 2), t + i * 0.095, 0.42));
        [5, 9, 12].forEach((s) => this.pluck(note(s), t + 0.78, 0.36));
        [0, 0.38, 0.76].forEach((d) => this.drum(t + d, 120, 42, 0.4, 0.7));
        break;
      case 'lose':
        [7, 5, 3, 1, 0].forEach((s, i) => this.pluck(note(s), t + i * 0.16, 0.36, this.fx, 1800));
        this.drum(t + 0.64, 90, 34, 0.7, 0.6);
        break;
      case 'draw':
        [5, 5, 3].forEach((s, i) => this.pluck(note(s), t + i * 0.2, 0.34));
        break;
      case 'found':
        this.drum(t, 150, 44, 0.5, 0.8);
        [5, 9].forEach((s) => this.pluck(note(s), t, 0.4));
        [7, 10, 12].forEach((s, i) => this.pluck(note(s), t + 0.16 + i * 0.08, 0.36));
        break;
      case 'message':
        this.clack(t, 0.22, 1.25);
        this.pluck(note(9), t + 0.01, 0.2);
        break;
      case 'tick':
        this.clack(t, 0.34, n % 2 ? 1 : 0.86);
        break;
    }
  }

  /* ---- music ---- */

  private startMusic() {
    if (this.timer || !this.ctx) return;
    this.step = 0;
    this.nextAt = this.ctx.currentTime + 0.15;
    this.compose();
    this.timer = window.setInterval(() => this.schedule(), 60);
  }

  private stopMusic() {
    window.clearInterval(this.timer);
    this.timer = 0;
  }

  /** A new two-bar phrase that wanders around the scale and leaves room to breathe. */
  private compose() {
    let at = 5 + Math.floor(Math.random() * 4);
    const density = 0.3 + this.tension * 0.28;
    this.phrase = Array.from({ length: 32 }, (_, i) => {
      if (Math.random() > (i % 4 === 0 ? density + 0.3 : i % 2 === 0 ? density : density * 0.35)) return null;
      at = Math.max(2, Math.min(13, at + Math.round((Math.random() - 0.5) * 4)));
      return at;
    });
  }

  private schedule() {
    const c = this.ctx!;
    if (c.state !== 'running') return;
    // a backgrounded tab falls behind: skip ahead rather than play everything at once
    if (this.nextAt < c.currentTime - 0.2) this.nextAt = c.currentTime + 0.05;
    const sixteenth = 60 / (74 + this.tension * 14) / 4;
    while (this.nextAt < c.currentTime + 0.18) {
      const t = this.nextAt;
      const i = this.step % 32;
      const n = this.phrase[i];
      if (n !== null) this.pluck(note(n), t, i % 8 === 0 ? 0.3 : 0.2, this.band, 2600);
      if (i === 0) this.drone(t, sixteenth * 32, Math.floor(this.step / 32) % 4 === 2 ? 5 : 0);
      if (i % 16 === 0) this.drum(t, 88, 40, 0.5, 0.5 + this.tension * 0.2, this.band);
      if (this.tension > 0.35 && (i % 16 === 6 || i % 16 === 11)) this.drum(t, 104, 52, 0.28, 0.32, this.band);
      if (i % 8 === 4) this.clack(t, 0.1, 0.8, this.band);
      if (this.tension > 0.6 && i % 4 === 2) this.clack(t, 0.055, 1.25, this.band);
      this.step++;
      if (this.step % 32 === 0) this.compose();
      this.nextAt += sixteenth;
    }
  }

  private drone(at: number, time: number, semis: number) {
    const c = this.ctx!;
    const root = 73.42 * 2 ** (semis / 12);
    const lp = c.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(180, at);
    lp.frequency.linearRampToValueAtTime(420 + this.tension * 360, at + time * 0.5);
    lp.frequency.linearRampToValueAtTime(180, at + time);
    const v = c.createGain();
    v.gain.setValueAtTime(0, at);
    v.gain.linearRampToValueAtTime(0.085, at + time * 0.3);
    v.gain.linearRampToValueAtTime(0, at + time * 1.08);
    lp.connect(v);
    v.connect(this.band);
    [[1, -5], [1, 5], [1.5, 3], [2, -2]].forEach(([k, cents]) => {
      const o = c.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = root * k;
      o.detune.value = cents;
      o.connect(lp);
      o.start(at);
      o.stop(at + time * 1.1);
    });
  }

  suspend(on: boolean) {
    if (!this.ctx) return;
    if (on) void this.ctx.suspend();
    else void this.ctx.resume();
  }
}

export const sound = new Sound();
