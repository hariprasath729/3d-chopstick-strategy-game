import { useMemo, type CSSProperties } from 'react';
import { letter, type Stroke } from '../lib/glyphs';
import { cn } from '../utils/cn';

const BUTT = 0.08;
const TIP = 0.046;

/** One stroke as a tapered quad. SVG runs top-down, so y flips. */
function quad([x1, y1, x2, y2]: Stroke) {
  const l = Math.hypot(x2 - x1, y2 - y1);
  const nx = -(y2 - y1) / l;
  const ny = (x2 - x1) / l;
  return [
    [x1 + nx * BUTT, y1 + ny * BUTT],
    [x2 + nx * TIP, y2 + ny * TIP],
    [x2 - nx * TIP, y2 - ny * TIP],
    [x1 - nx * BUTT, y1 - ny * BUTT],
  ]
    .map(([x, y]) => `${x.toFixed(3)},${(1 - y).toFixed(3)}`)
    .join(' ');
}

interface Props {
  text: string;
  /** What a screen reader says instead of `text`. */
  label?: string;
  className?: string;
  /** Lay the sticks down one after another. */
  build?: boolean;
  /** Keep shuffling them, while something is going on. */
  shuffle?: boolean;
  hidden?: boolean;
}

/** Text set in the game's own chopstick lettering. Size it by height. */
export function StickText({ text, label, className, build, shuffle, hidden }: Props) {
  const { width, strokes } = useMemo(() => letter(text), [text]);
  return (
    <svg
      viewBox={`-0.1 -0.13 ${(width + 0.2).toFixed(3)} 1.26`}
      className={cn('stick-text', build && 'stick-build', shuffle && 'stick-shuffle', className)}
      {...(hidden ? { 'aria-hidden': true } : { role: 'img', 'aria-label': label ?? text })}
    >
      {strokes.map((s, i) => (
        <polygon key={i} points={quad(s)} style={build || shuffle ? ({ '--i': i, '--r': `${((i * 47) % 90) - 45}deg` } as CSSProperties) : undefined} />
      ))}
    </svg>
  );
}
