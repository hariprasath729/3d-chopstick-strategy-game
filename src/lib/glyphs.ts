/**
 * An alphabet built from chopsticks. The 3D logo and every headline in the interface
 * are laid out from these strokes, so the lettering is the same object in both places.
 *
 * Letters are one unit tall, x to the right, y up. Each stroke runs from the thick end
 * of a stick to its tip.
 */
export type Stroke = readonly [x1: number, y1: number, x2: number, y2: number];
interface Glyph {
  w: number;
  s: Stroke[];
}

const post = (x: number): Stroke => [x, 1.05, x, -0.05];

const GLYPHS: Record<string, Glyph> = {
  A: { w: 0.76, s: [[0.42, 1.05, 0.03, -0.04], [0.34, 1.05, 0.73, -0.04], [0.1, 0.32, 0.66, 0.32]] },
  B: { w: 0.6, s: [post(0.07), [0, 1, 0.56, 0.74], [0.56, 0.8, 0.03, 0.5], [0.03, 0.55, 0.6, 0.24], [0.6, 0.3, 0, 0]] },
  C: { w: 0.62, s: [[0.62, 1, 0.02, 0.8], [0.08, 0.93, 0.08, 0.07], [0.02, 0.2, 0.62, 0]] },
  D: { w: 0.64, s: [post(0.07), [0, 1, 0.62, 0.76], [0.57, 0.88, 0.57, 0.12], [0.62, 0.24, 0, 0]] },
  E: { w: 0.56, s: [post(0.07), [0, 0.96, 0.56, 0.96], [0, 0.5, 0.48, 0.5], [0, 0.04, 0.56, 0.04]] },
  F: { w: 0.54, s: [post(0.07), [0, 0.96, 0.54, 0.96], [0, 0.52, 0.46, 0.52]] },
  G: { w: 0.66, s: [[0.62, 1, 0.02, 0.8], [0.08, 0.93, 0.08, 0.07], [0.02, 0.2, 0.66, 0], [0.6, 0.5, 0.6, -0.04], [0.32, 0.46, 0.68, 0.46]] },
  H: { w: 0.64, s: [post(0.07), post(0.57), [-0.02, 0.5, 0.66, 0.5]] },
  I: { w: 0.14, s: [post(0.07)] },
  J: { w: 0.5, s: [[0.43, 1.05, 0.43, 0], [0.5, 0.02, 0, 0.16]] },
  K: { w: 0.62, s: [post(0.07), [0.58, 1.04, 0.03, 0.4], [0.18, 0.62, 0.62, -0.05]] },
  L: { w: 0.54, s: [post(0.07), [0, 0.04, 0.54, 0.04]] },
  M: { w: 0.84, s: [post(0.07), [0.04, 1.04, 0.45, 0.32], [0.8, 1.04, 0.39, 0.32], post(0.77)] },
  N: { w: 0.68, s: [post(0.07), [0.03, 1.04, 0.65, -0.04], post(0.61)] },
  O: { w: 0.66, s: [post(0.08), post(0.58), [-0.02, 0.95, 0.68, 0.95], [0.68, 0.05, -0.02, 0.05]] },
  P: { w: 0.58, s: [post(0.07), [0, 1, 0.58, 0.72], [0.58, 0.78, 0.02, 0.46]] },
  Q: { w: 0.7, s: [post(0.08), post(0.58), [-0.02, 0.95, 0.68, 0.95], [0.68, 0.05, -0.02, 0.05], [0.38, 0.34, 0.74, -0.12]] },
  R: { w: 0.6, s: [post(0.07), [0, 1, 0.58, 0.74], [0.58, 0.8, 0.02, 0.5], [0.16, 0.54, 0.6, -0.05]] },
  S: { w: 0.6, s: [[0.6, 0.96, 0, 0.96], [0.07, 1.04, 0.07, 0.42], [0, 0.5, 0.6, 0.5], [0.53, 0.58, 0.53, -0.04], [0.6, 0.04, 0, 0.04]] },
  T: { w: 0.68, s: [[0, 0.96, 0.68, 0.96], [0.34, 1.05, 0.34, -0.05]] },
  U: { w: 0.66, s: [post(0.08), post(0.58), [-0.02, 0.05, 0.68, 0.05]] },
  V: { w: 0.74, s: [[0.02, 1.05, 0.41, -0.05], [0.72, 1.05, 0.33, -0.05]] },
  W: { w: 1, s: [[0.02, 1.05, 0.3, -0.05], [0.52, 0.88, 0.24, -0.05], [0.48, 0.88, 0.76, -0.05], [0.98, 1.05, 0.7, -0.05]] },
  X: { w: 0.68, s: [[0.02, 1.05, 0.66, -0.05], [0.66, 1.05, 0.02, -0.05]] },
  Y: { w: 0.7, s: [[0.02, 1.05, 0.38, 0.44], [0.68, 1.05, 0.32, 0.44], [0.35, 0.54, 0.35, -0.05]] },
  Z: { w: 0.62, s: [[0, 0.96, 0.62, 0.96], [0.58, 1.02, 0.04, -0.02], [0, 0.04, 0.62, 0.04]] },
  0: { w: 0.6, s: [post(0.07), post(0.53), [-0.01, 0.95, 0.61, 0.95], [0.61, 0.05, -0.01, 0.05]] },
  1: { w: 0.32, s: [post(0.24), [0.3, 1, 0, 0.72]] },
  2: { w: 0.58, s: [[0, 0.96, 0.58, 0.96], [0.51, 1.04, 0.51, 0.42], [0.58, 0.5, 0, 0.5], [0.07, 0.58, 0.07, -0.04], [0, 0.04, 0.58, 0.04]] },
  3: { w: 0.56, s: [[0, 0.96, 0.56, 0.96], [0.1, 0.5, 0.56, 0.5], [0, 0.04, 0.56, 0.04], post(0.49)] },
  4: { w: 0.66, s: [[0.08, 1.05, 0.08, 0.38], [0, 0.46, 0.66, 0.46], post(0.5)] },
  5: { w: 0.58, s: [[0.58, 0.96, 0, 0.96], [0.07, 1.04, 0.07, 0.42], [0, 0.5, 0.58, 0.5], [0.51, 0.58, 0.51, -0.04], [0.58, 0.04, 0, 0.04]] },
  6: { w: 0.58, s: [post(0.07), [0.58, 0.96, 0, 0.96], [0, 0.5, 0.58, 0.5], [0.51, 0.58, 0.51, -0.04], [0, 0.04, 0.58, 0.04]] },
  7: { w: 0.6, s: [[0, 0.96, 0.6, 0.96], [0.57, 1.04, 0.18, -0.05]] },
  8: { w: 0.58, s: [post(0.07), post(0.51), [0, 0.96, 0.58, 0.96], [0, 0.5, 0.58, 0.5], [0, 0.04, 0.58, 0.04]] },
  9: { w: 0.58, s: [post(0.51), [0.58, 0.96, 0, 0.96], [0.07, 1.04, 0.07, 0.42], [0, 0.5, 0.58, 0.5], [0, 0.04, 0.58, 0.04]] },
  '-': { w: 0.4, s: [[0, 0.5, 0.4, 0.5]] },
  '!': { w: 0.14, s: [[0.07, 1.05, 0.07, 0.3], [0.07, 0.12, 0.07, -0.05]] },
};

const GAP = 0.2;
const SPACE = 0.38;

export interface Lettering {
  width: number;
  strokes: Stroke[];
}

/** Lays out one line. With `fit`, letters spread out until the line is that wide. */
export function letter(text: string, fit?: number): Lettering {
  const chars = [...text.toUpperCase()].filter((c) => c === ' ' || GLYPHS[c]);
  const natural = chars.reduce((w, c, i) => w + (c === ' ' ? SPACE - GAP : GLYPHS[c].w) + (i ? GAP : 0), 0);
  const gap = GAP + (fit && chars.length > 1 ? (fit - natural) / (chars.length - 1) : 0);
  const strokes: Stroke[] = [];
  let x = 0;
  chars.forEach((c, i) => {
    if (i) x += gap;
    if (c === ' ') x += SPACE - GAP;
    else {
      GLYPHS[c].s.forEach(([x1, y1, x2, y2]) => strokes.push([x + x1, y1, x + x2, y2]));
      x += GLYPHS[c].w;
    }
  });
  return { width: x, strokes };
}

/** True when every character can be drawn with sticks. */
export const canLetter = (text: string) => [...text.toUpperCase()].every((c) => c === ' ' || GLYPHS[c]);

/** The two-line logo, both lines set to the same width. */
export const LOGO_GAP = 0.36;
export function logoLines() {
  const top = letter('3D CHOP');
  const bottom = letter('STICKS', top.width);
  const height = 2 + LOGO_GAP;
  return {
    width: top.width,
    height,
    strokes: [
      ...top.strokes.map(([a, b, c, d]): Stroke => [a, b + 1 + LOGO_GAP, c, d + 1 + LOGO_GAP]),
      ...bottom.strokes,
    ],
  };
}
