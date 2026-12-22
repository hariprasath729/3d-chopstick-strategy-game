import type { Quality } from './types';

export interface Tier {
  dpr: number;
  samples: number;
  shadow: number;
  /** Table reflection resolution relative to the screen. 0 turns it off. */
  mirror: number;
  bloom: boolean;
}

export const TIERS: Record<'high' | 'medium' | 'low', Tier> = {
  high: { dpr: 2, samples: 4, shadow: 2048, mirror: 0.5, bloom: true },
  medium: { dpr: 1.5, samples: 2, shadow: 1024, mirror: 0.35, bloom: true },
  low: { dpr: 1, samples: 0, shadow: 1024, mirror: 0, bloom: false },
};
const ORDER = ['high', 'medium', 'low'] as const;

/** Renderers that run on the CPU. They start at the bottom instead of working their way down. */
const SOFTWARE = /swiftshader|llvmpipe|software|basic render/i;

export function isSoftware(gl: WebGLRenderingContext | WebGL2RenderingContext) {
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  return SOFTWARE.test(String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER)));
}

/**
 * Keeps the frame rate up. On Auto it watches real frame times and first trims resolution,
 * then steps down a tier. It never climbs back mid-game, which would show as flicker.
 */
export class Governor {
  private mode: Quality | null = null;
  private level = 0;
  private scale = 1;
  private frames: number[] = [];
  private skip = 0;
  private awful = 0;

  constructor(
    private readonly software: boolean,
    private readonly apply: (t: Tier, scale: number) => void,
  ) {}

  set(mode: Quality) {
    if (mode === this.mode) return;
    this.mode = mode;
    const phone = matchMedia('(pointer: coarse)').matches;
    const auto = mode === 'auto';
    this.level = auto ? (this.software ? 2 : phone ? 1 : 0) : ORDER.indexOf(mode);
    this.use(auto && this.software ? 0.6 : 1);
  }

  private use(scale: number) {
    this.scale = scale;
    this.frames = [];
    this.awful = 0;
    this.skip = 4; // resizing and recompiling make the next few frames meaningless
    this.apply(TIERS[ORDER[this.level]], scale);
  }

  private worsen() {
    if (this.scale > 0.75) this.use(this.scale - 0.15);
    else if (this.level < 2) {
      this.level++;
      this.use(1);
    } else if (this.scale > 0.45) this.use(this.scale - 0.1);
  }

  tick(ms: number) {
    if (this.mode !== 'auto') return;
    if (this.skip > 0) {
      this.skip--;
      return;
    }
    // three dreadful frames in a row are evidence enough
    this.awful = ms > 140 ? this.awful + 1 : 0;
    if (this.awful >= 3) {
      if (this.level < 2) {
        this.level = 2;
        return this.use(0.8);
      }
      return this.worsen();
    }
    this.frames.push(ms);
    if (this.frames.length < 50) return;
    const mid = [...this.frames].sort((a, b) => a - b)[25];
    this.frames = [];
    if (mid > 20) this.worsen();
  }
}
