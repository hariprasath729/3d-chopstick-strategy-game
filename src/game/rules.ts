/** Pure rules of Chopsticks. Nothing in here knows about rendering, sound or the DOM. */

export type Player = 0 | 1;
/** 0 = left, 1 = right, always from that player's own point of view. */
export type Side = 0 | 1;
export type Fingers = readonly [number, number];
export type Variant = 'rollover' | 'cutoff' | 'exact';

export interface Rules {
  variant: Variant;
  /** May a split move every finger onto one hand, putting the other out of play? */
  sacrifice: boolean;
}

export interface Board {
  hands: readonly [Fingers, Fingers];
  turn: Player;
}

export type Attack = { kind: 'attack'; from: Side; to: Side };
export type Split = { kind: 'split'; left: number; right: number };
export type Move = Attack | Split;

export const LIMIT = 5;
/** Repeats of one position before a match is called a draw. */
export const REPEATS = 3;
/** Hard stop for matches that never repeat but never end either. */
export const MAX_TURNS = 120;
export type EndReason = 'knockout' | 'repetition' | 'deadlock' | 'limit' | 'resigned' | 'abandoned' | 'timeout';
export const MAX_FINGERS = LIMIT - 1;
export const other = (p: Player): Player => (p === 0 ? 1 : 0);
export const total = (f: Fingers) => f[0] + f[1];
export const isBeaten = (f: Fingers) => f[0] === 0 && f[1] === 0;

/**
 * Fingers left on a hand after it is tapped, or null when the tap is not allowed.
 * Exactly five knocks the hand out under every variant.
 */
export function tap(variant: Variant, target: number, by: number): number | null {
  const sum = target + by;
  if (sum < LIMIT) return sum;
  if (sum === LIMIT) return 0;
  if (variant === 'rollover') return sum - LIMIT;
  if (variant === 'cutoff') return 0;
  return null;
}

const samePair = (a: Fingers, b: Fingers) => (a[0] === b[0] && a[1] === b[1]) || (a[0] === b[1] && a[1] === b[0]);

export function legalAttacks(board: Board, rules: Rules): Attack[] {
  const mine = board.hands[board.turn];
  const theirs = board.hands[other(board.turn)];
  const out: Attack[] = [];
  for (const from of [0, 1] as const) {
    if (!mine[from]) continue;
    for (const to of [0, 1] as const) {
      if (theirs[to] && tap(rules.variant, theirs[to], mine[from]) !== null) out.push({ kind: 'attack', from, to });
    }
  }
  return out;
}

/** Every new way to share the same total. Swapping the two numbers is not a move. */
export function legalSplits(hand: Fingers, rules: Rules): Split[] {
  const sum = total(hand);
  const out: Split[] = [];
  for (let left = MAX_FINGERS; left >= 0; left--) {
    const right = sum - left;
    if (right < 0 || right > MAX_FINGERS) continue;
    if (samePair(hand, [left, right])) continue;
    if (!rules.sacrifice && (left === 0 || right === 0)) continue;
    out.push({ kind: 'split', left, right });
  }
  return out;
}

export const legalMoves = (board: Board, rules: Rules): Move[] => [...legalAttacks(board, rules), ...legalSplits(board.hands[board.turn], rules)];

export function applyMove(board: Board, move: Move, rules: Rules): Board {
  const me = board.turn;
  const foe = other(me);
  const hands: [Fingers, Fingers] = [board.hands[0], board.hands[1]];
  if (move.kind === 'attack') {
    const next = tap(rules.variant, hands[foe][move.to], hands[me][move.from]);
    if (next === null || !hands[me][move.from] || !hands[foe][move.to]) throw new Error('Illegal attack');
    hands[foe] = move.to === 0 ? [next, hands[foe][1]] : [hands[foe][0], next];
  } else {
    if (!legalSplits(hands[me], rules).some((s) => s.left === move.left && s.right === move.right)) throw new Error('Illegal split');
    hands[me] = [move.left, move.right];
  }
  return { hands, turn: foe };
}

export const sameMove = (a: Move, b: Move) =>
  a.kind === 'attack' ? b.kind === 'attack' && a.from === b.from && a.to === b.to : b.kind === 'split' && a.left === b.left && a.right === b.right;

export const passTurn = (board: Board): Board => ({ hands: board.hands, turn: other(board.turn) });

export function winnerOf(board: Board): Player | null {
  if (isBeaten(board.hands[0])) return 1;
  if (isBeaten(board.hands[1])) return 0;
  return null;
}

/** Neither side can attack or split. Only Exact only can lock up like this. */
export const isDeadlock = (board: Board, rules: Rules) =>
  !legalMoves(board, rules).length && !legalMoves(passTurn(board), rules).length;

/** Identical positions share a key: left and right are interchangeable. */
export function positionKey(board: Board) {
  const s = (f: Fingers) => (f[0] >= f[1] ? `${f[0]}${f[1]}` : `${f[1]}${f[0]}`);
  return `${s(board.hands[0])}/${s(board.hands[1])}/${board.turn}`;
}

export const VARIANTS: { id: Variant; name: string; short: string; example: string }[] = [
  { id: 'rollover', name: 'Rollover', short: 'Go past five and the hand keeps what is left over.', example: '4 + 3 = 7, so the hand holds 2' },
  { id: 'cutoff', name: 'Cutoff', short: 'Five or more knocks the hand out.', example: '4 + 3 = 7, so the hand is out' },
  { id: 'exact', name: 'Exact only', short: 'You cannot push a hand past five.', example: '4 + 3 = 7, so the attack is illegal' },
];
export const variantName = (v: Variant) => VARIANTS.find((x) => x.id === v)!.name;
