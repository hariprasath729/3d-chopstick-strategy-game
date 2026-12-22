import type { Skill } from './ai';
import type { Fingers, Player, Rules } from './rules';

export interface Level {
  id: number;
  title: string;
  /** What is new or different, in one line. */
  note: string;
  rules: Rules;
  skill: Skill;
  /** Seconds per turn, or null for no clock. */
  clock: number | null;
  start: readonly [Fingers, Fingers];
  first: Player;
  /** Finish within this many of your own turns for the third star. */
  par: number;
}

const even: readonly [Fingers, Fingers] = [[1, 1], [1, 1]];
const free = (variant: Rules['variant']): Rules => ({ variant, sacrifice: true });

/**
 * Order and settings come from simulating about 3,000 games per level against a casual and
 * a good player: the average win rate falls at every step (npm run check).
 */
export const LEVELS: Level[] = [
  { id: 1, title: 'First taps', note: 'The computer mostly guesses.', rules: free('cutoff'), skill: { depth: 1, slip: 0.85 }, clock: null, start: even, first: 0, par: 5 },
  { id: 2, title: 'It taps back', note: 'It now takes easy knockouts.', rules: free('rollover'), skill: { depth: 1, slip: 0.6 }, clock: null, start: even, first: 0, par: 8 },
  { id: 3, title: 'Exactly five', note: 'You cannot push a hand past five.', rules: free('exact'), skill: { depth: 1, slip: 0.4 }, clock: null, start: even, first: 0, par: 9 },
  { id: 4, title: 'On the clock', note: '20 seconds a turn, and it plans ahead.', rules: free('rollover'), skill: { depth: 3, slip: 0.3 }, clock: 20, start: even, first: 0, par: 9 },
  { id: 5, title: 'Loaded hand', note: 'You start with three on your left hand.', rules: free('cutoff'), skill: { depth: 3, slip: 0.16 }, clock: 18, start: [[3, 1], [1, 1]], first: 0, par: 7 },
  { id: 6, title: 'Three turns ahead', note: 'It makes half as many mistakes.', rules: free('rollover'), skill: { depth: 3, slip: 0.18 }, clock: 16, start: even, first: 0, par: 12 },
  { id: 7, title: 'No spare fingers', note: 'Exact only, against a careful player.', rules: free('exact'), skill: { depth: 3, slip: 0.26 }, clock: 16, start: even, first: 0, par: 10 },
  { id: 8, title: 'Quick hands', note: '10 seconds a turn.', rules: free('rollover'), skill: { depth: 4, slip: 0.12 }, clock: 10, start: even, first: 0, par: 14 },
  { id: 9, title: 'It goes first', note: 'Cutoff, and the computer opens.', rules: free('cutoff'), skill: { depth: 5, slip: 0.05 }, clock: 12, start: even, first: 1, par: 10 },
  { id: 10, title: 'One hand down', note: 'You start with a single hand.', rules: free('rollover'), skill: { depth: 4, slip: 0.1 }, clock: 12, start: [[2, 0], [1, 1]], first: 0, par: 15 },
  { id: 11, title: 'Knows it all', note: 'It has worked out every position.', rules: free('rollover'), skill: { depth: 'solved', slip: 0.065 }, clock: 10, start: even, first: 0, par: 13 },
  { id: 12, title: 'Eight seconds', note: 'It opens, it rarely slips, and time is short.', rules: free('rollover'), skill: { depth: 'solved', slip: 0.03 }, clock: 8, start: even, first: 1, par: 13 },
];
