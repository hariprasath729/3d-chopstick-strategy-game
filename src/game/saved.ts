import { createStore } from '../lib/store';
import type { StageSettings } from '../scene/types';
import type { Difficulty } from './ai';
import { LEVELS } from './levels';
import type { Variant } from './rules';

export interface Settings extends StageSettings {
  sfx: boolean;
  sfxVolume: number;
  music: boolean;
  musicVolume: number;
  /** Turn clock in the levels that have one. */
  clock: boolean;
  /** Show what online opponents say. */
  chat: boolean;
}

export const settings = createStore<Settings>('chopsticks.settings', {
  sfx: true,
  sfxVolume: 0.8,
  music: true,
  musicVolume: 0.45,
  quality: 'auto',
  motion: !matchMedia('(prefers-reduced-motion: reduce)').matches,
  turnView: false,
  clock: true,
  chat: true,
  angle: 'classic',
  tones: [1, 3],
});

export interface Setup {
  /** Against the computer: a single match or the levels. */
  mode: 'cpu' | 'level';
  /** Rules you accept in online matchmaking. */
  online: Variant[];
  variant: Variant;
  sacrifice: boolean;
  difficulty: Difficulty;
  names: [string, string];
}

/** The last match set-up, so each page opens where you left it. */
export const setup = createStore<Setup>('chopsticks.setup', {
  mode: 'cpu',
  online: ['rollover', 'cutoff', 'exact'],
  variant: 'rollover',
  sacrifice: true,
  difficulty: 'easy',
  names: ['Player A', 'Player B'],
});

export interface LevelRecord {
  score: number;
  stars: number;
}
export const progress = createStore<{ levels: Record<number, LevelRecord> }>('chopsticks.progress', { levels: {} });

/** A level opens once the one before it has been beaten. */
export const isOpen = (id: number) => id === 1 || Boolean(progress.get().levels[id - 1]);
export const nextLevel = () => LEVELS.find((l) => !progress.get().levels[l.id]) ?? LEVELS[LEVELS.length - 1];
export const totalScore = (levels: Record<number, LevelRecord>) => Object.values(levels).reduce((n, r) => n + r.score, 0);

/** Keeps the best of each. Returns whether the score is a new record. */
export function recordLevel(id: number, score: number, stars: number) {
  const levels = progress.get().levels;
  const old = levels[id];
  progress.set({ levels: { ...levels, [id]: { score: Math.max(score, old?.score ?? 0), stars: Math.max(stars, old?.stars ?? 0) } } });
  return !old || score > old.score;
}
