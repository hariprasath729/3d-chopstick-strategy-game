import { applyMove, isBeaten, legalMoves, other, passTurn, positionKey, tap, total, type Board, type Move, type Player, type Rules } from './rules';
import { verdict } from './solver';

export interface Skill {
  /** Turns of look-ahead. 'solved' plays from the complete solution of the game. */
  depth: number | 'solved';
  /** Chance per turn of playing a move it has not thought through. */
  slip: number;
}

export type Difficulty = 'easy' | 'medium' | 'hard';

export const DIFFICULTY: Record<Difficulty, { name: string; blurb: string; skill: Skill }> = {
  easy: { name: 'Easy', blurb: 'Takes a knockout when it sees one, otherwise guesses.', skill: { depth: 1, slip: 0.45 } },
  medium: { name: 'Medium', blurb: 'Looks three turns ahead and slips now and then.', skill: { depth: 3, slip: 0.14 } },
  hard: { name: 'Hard', blurb: 'Knows every position in the game. Rarely slips.', skill: { depth: 'solved', slip: 0.04 } },
};

const WIN = 1000;

/** Rough worth of a position for `me`: living hands first, then who is threatening whom. */
function evaluate(board: Board, me: Player, rules: Rules) {
  const mine = board.hands[me];
  const theirs = board.hands[other(me)];
  const alive = (f: readonly number[]) => f.filter(Boolean).length;
  let score = 40 * (alive(mine) - alive(theirs));
  const threats = (a: readonly number[], b: readonly number[]) =>
    a.reduce((n, x) => n + b.filter((y) => x && y && tap(rules.variant, y, x) === 0).length, 0);
  const myMove = board.turn === me;
  score += threats(mine, theirs) * (myMove ? 11 : 4);
  score -= threats(theirs, mine) * (myMove ? 4 : 11);
  // fewer fingers are harder to finish off
  score += (total(theirs) - total(mine)) * 1.2;
  return score;
}

function search(board: Board, rules: Rules, depth: number, alpha: number, beta: number): number {
  const me = board.turn;
  if (isBeaten(board.hands[me])) return -WIN - depth;
  if (isBeaten(board.hands[other(me)])) return WIN + depth;
  if (depth === 0) return evaluate(board, me, rules);
  const moves = legalMoves(board, rules);
  if (!moves.length) return -search(passTurn(board), rules, depth - 1, -beta, -alpha);
  let best = -Infinity;
  for (const m of moves) {
    best = Math.max(best, -search(applyMove(board, m, rules), rules, depth - 1, -beta, -alpha));
    alpha = Math.max(alpha, best);
    if (alpha >= beta) break;
  }
  return best;
}

/** Scores a move from the full solution: win fast, lose slowly, and in level positions set traps. */
function solvedScore(board: Board, move: Move, rules: Rules) {
  const after = applyMove(board, move, rules);
  const v = verdict(after, rules); // seen by the opponent
  if (v.value === -1) return WIN - v.plies;
  if (v.value === 1) return -WIN + v.plies;
  const replies = legalMoves(after, rules);
  const blunders = replies.filter((r) => verdict(applyMove(after, r, rules), rules).value === 1).length;
  return replies.length ? (blunders / replies.length) * 60 + evaluate(after, board.turn, rules) * 0.15 : 0;
}

/**
 * Picks a move for the side to move. `seen` counts how often each position has already
 * occurred, so the computer does not shuffle back and forth unless it needs the draw.
 */
export function chooseMove(board: Board, rules: Rules, skill: Skill, seen: ReadonlyMap<string, number>, random: () => number = Math.random): Move | null {
  const moves = legalMoves(board, rules);
  if (!moves.length) return null;
  const me = board.turn;
  // never miss a move that ends the game, whatever the level
  const finish = moves.find((m) => isBeaten(applyMove(board, m, rules).hands[other(me)]));
  if (finish) return finish;

  if (random() < skill.slip) {
    // a careless player still prefers tapping to reshuffling
    const taps = moves.filter((m) => m.kind === 'attack');
    const pool = taps.length && random() < 0.8 ? taps : moves;
    return pool[Math.floor(random() * pool.length)];
  }

  const scored = moves.map((move) => {
    const after = applyMove(board, move, rules);
    let score = skill.depth === 'solved' ? solvedScore(board, move, rules) : -search(after, rules, skill.depth - 1, -Infinity, Infinity);
    const repeats = seen.get(positionKey(after)) ?? 0;
    if (Math.abs(score) < WIN / 2) score -= repeats * 45;
    if (move.kind === 'split') score -= 1.5; // splitting has to earn its turn
    return { move, score };
  });
  const best = Math.max(...scored.map((s) => s.score));
  const close = scored.filter((s) => best - s.score < 0.75);
  return close[Math.floor(random() * close.length)].move;
}
