import { LIMIT, other, tap, type Board, type Move, type Player, type Rules, type Side } from './rules';

export const POINTS = { finger: 10, knockout: 150, streak: 75, revive: 50, win: 500, bothHands: 200, second: 5, underPar: 40 };

export interface Line {
  player: Player;
  title: string;
  detail: string;
  mark: 'out' | 'revive' | null;
}
export interface Award {
  label: string;
  points: number;
  /** The hand the points pop up from. */
  on: Player;
  side: Side;
}

const HAND = ['left', 'right'] as const;
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

/**
 * Puts a turn into words and points. `streak` holds each player's run of knockouts and is updated
 * in place, so replaying a match from its first move always gives the same history and score.
 */
export function tell(board: Board, move: Move | null, rules: Rules, streak: [number, number], late = false): { line: Line; award: Award | null } {
  const me = board.turn;
  const foe = other(me);
  const when = late ? ' (time ran out)' : '';
  if (!move) return { line: { player: me, title: 'Passes', detail: 'No legal move', mark: null }, award: null };

  if (move.kind === 'attack') {
    const by = board.hands[me][move.from];
    const was = board.hands[foe][move.to];
    const now = tap(rules.variant, was, by);
    const out = now === 0;
    const end = out ? ', out' : was + by > LIMIT ? `, leaves ${now}` : '';
    const line: Line = { player: me, title: `${cap(HAND[move.from])} taps ${HAND[move.to]}${when}`, detail: `${was} + ${by} = ${was + by}${end}`, mark: out ? 'out' : null };
    if (!out) return { line, award: { label: 'Taps', points: by * POINTS.finger, on: foe, side: move.to } };
    const chain = ++streak[me];
    streak[foe] = 0;
    return { line, award: { label: 'Knockouts', points: POINTS.knockout + (chain - 1) * POINTS.streak, on: foe, side: move.to } };
  }

  const was = board.hands[me];
  const now = [move.left, move.right];
  const back = ([0, 1] as const).find((i) => !was[i] && now[i]);
  const gone = ([0, 1] as const).find((i) => was[i] && !now[i]);
  const note = back !== undefined ? `, ${HAND[back]} is back` : gone !== undefined ? `, ${HAND[gone]} is empty` : '';
  return {
    line: { player: me, title: `Splits ${was[0]} + ${was[1]}${when}`, detail: `into ${now[0]} + ${now[1]}${note}`, mark: back !== undefined ? 'revive' : null },
    award: back === undefined ? null : { label: 'Revivals', points: POINTS.revive, on: me, side: back },
  };
}
