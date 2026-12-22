import { MAX_FINGERS, applyMove, isBeaten, legalMoves, passTurn, type Board, type Fingers, type Rules } from './rules';

/**
 * Chopsticks is small enough to solve outright. A position is just "my pair, their pair"
 * with me to move, which gives 15 x 15 states. Working backwards from finished games
 * labels every one of them as a forced win, a forced loss or a draw.
 */
export interface Verdict {
  /** From the side to move: 1 wins, -1 loses, 0 draws with correct play. */
  value: 1 | 0 | -1;
  /** Turns until the end when both sides play their best. 0 for draws. */
  plies: number;
}

export type Table = Map<number, Verdict>;

const pairKey = (f: Fingers) => Math.max(f[0], f[1]) * 5 + Math.min(f[0], f[1]);
/** Looks at the board from the side to move. */
export const stateKey = (b: Board) => pairKey(b.hands[b.turn]) * 25 + pairKey(b.hands[b.turn === 0 ? 1 : 0]);

const tables = new Map<string, Table>();

export function solve(rules: Rules): Table {
  const id = `${rules.variant}:${rules.sacrifice}`;
  const cached = tables.get(id);
  if (cached) return cached;

  const pairs: Fingers[] = [];
  for (let a = 0; a <= MAX_FINGERS; a++) for (let b = 0; b <= a; b++) pairs.push([a, b]);

  const next = new Map<number, number[]>();
  const table: Table = new Map();
  for (const mine of pairs)
    for (const theirs of pairs) {
      const board: Board = { hands: [mine, theirs], turn: 0 };
      const key = stateKey(board);
      if (isBeaten(mine)) table.set(key, { value: -1, plies: 0 });
      else if (isBeaten(theirs)) table.set(key, { value: 1, plies: 0 });
      else {
        const moves = legalMoves(board, rules);
        const after = moves.length ? moves.map((m) => applyMove(board, m, rules)) : [passTurn(board)];
        next.set(key, [...new Set(after.map(stateKey))]);
      }
    }

  // Each sweep settles positions one ply further from the end, so distances come out exact.
  for (let ply = 1; ; ply++) {
    const found: [number, Verdict][] = [];
    for (const [key, replies] of next) {
      if (table.has(key)) continue;
      const known = replies.map((r) => table.get(r));
      if (known.some((v) => v?.value === -1)) found.push([key, { value: 1, plies: ply }]);
      else if (known.every((v) => v?.value === 1)) found.push([key, { value: -1, plies: ply }]);
    }
    if (!found.length) break;
    found.forEach(([k, v]) => table.set(k, v));
  }
  for (const key of next.keys()) if (!table.has(key)) table.set(key, { value: 0, plies: 0 });
  tables.set(id, table);
  return table;
}

export const verdict = (board: Board, rules: Rules): Verdict => solve(rules).get(stateKey(board))!;
