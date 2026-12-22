/**
 * The authority on every online match. Each function takes a room, checks a request against it
 * and changes it, or throws a Refusal. No network, no database, no clock of its own: the caller
 * passes the time in, and carries out the returned effects once the change has been stored.
 */
import { randomInt, randomUUID } from 'node:crypto';
import { MAX_TURNS, REPEATS, applyMove, isDeadlock, legalMoves, other, passTurn, positionKey, sameMove, winnerOf, type Board, type EndReason, type Move, type Player, type Rules } from '../src/game/rules';
import type { Closed, LogEntry, Over, PlayerCard, Refused, RoomView, SeatView } from '../src/online/protocol';
import type { Saved } from './stats';

/** Every duration in milliseconds. */
export interface Pace {
  /** Thinking time per turn. */
  turn: number;
  /** From the first deal until the clock starts. */
  opening: number;
  /** Time for a move's animation, added before the next clock starts. */
  settle: number;
  /** Slack after the clock runs out, for moves still on their way. */
  late: number;
  /** How long a player may be offline in one match, all told. */
  away: number;
  /** From "opponent found" to the start. */
  found: number;
  /** How long two people who have just played are kept apart, in case somebody else is waiting. */
  avoid: number;
  /** After the host presses start. */
  countdown: number;
  /** Rooms nobody uses are closed after this. */
  lobby: number;
  lobbyAway: number;
  after: number;
  /** How often a server with players on it says so, and looks for rooms another server left behind. */
  beat: number;
  rescue: number;
}
export const PACE: Pace = { turn: 30_000, opening: 2_500, settle: 1_800, late: 1_500, away: 90_000, found: 8_000, avoid: 8_000, countdown: 3_000, lobby: 1_800_000, lobbyAway: 60_000, after: 600_000, beat: 30_000, rescue: 60_000 };

/** Turns in a row the clock may decide before the match is lost. */
const MAX_IDLE = 3;
/** Both screens wait this long at most, so a move starts on them at the same moment. */
const MAX_LEAD = 250;

export interface Seat {
  uid: number;
  card: PlayerCard;
  ready: boolean;
  online: boolean;
  /** When `online` last changed. */
  since: number;
  /** Offline time left in this match. */
  away: number;
  rtt: number | null;
  gone: boolean;
}

export interface Game {
  id: string;
  opener: Player;
  board: Board;
  log: LogEntry[];
  seen: Record<string, number>;
  /** Moves made, not counting passes. */
  turns: number;
  startedAt: number;
  endedAt: number;
  deadline: number | null;
  /** What was on the clock when the player to move went offline. */
  left: number;
  idle: [number, number];
  over: { winner: Player | null; reason: EndReason; ranked: boolean | null; streaks: [number, number]; changes: [number, number] } | null;
  /** Next attempt to save the result. Null once it is safe. */
  saveAt: number | null;
  again: [boolean, boolean];
}

export interface Room {
  id: string;
  v: number;
  friend: boolean;
  code: string | null;
  rules: Rules;
  host: Player;
  seats: [Seat | null, Seat | null];
  /** Players the host has sent away. */
  barred: number[];
  phase: RoomView['phase'];
  startsAt: number | null;
  /** Who moves first in the next match. */
  opener: Player;
  series: [number, number];
  game: Game | null;
  touched: number;
  /** The next moment something has to happen by itself. */
  wakeAt: number;
  /** When the store last pushed back its expiry date. */
  renewed: number;
}

export type Effect =
  /** Changed, but nothing a player needs to hear about. */
  | { do: 'keep' }
  /** Send both players the room again. */
  | { do: 'show' }
  | { do: 'moved'; from: number; playAt: number }
  | { do: 'close'; uid: number; why: Closed }
  | { do: 'record' };
const SHOW: Effect[] = [{ do: 'show' }];

export class Refusal extends Error {
  constructor(readonly code: Refused) {
    super(code);
  }
}

const BOTH = [0, 1] as const;
const newSeat = (uid: number, card: PlayerCard, now: number): Seat => ({ uid, card, ready: false, online: true, since: now, away: 0, rtt: null, gone: false });

export function newRoom(friend: boolean, code: string | null, rules: Rules, now: number): Room {
  return {
    id: randomUUID(), v: 0, friend, code, rules, host: 0, seats: [null, null], barred: [], phase: 'lobby', startsAt: null,
    opener: randomInt(2) as Player, series: [0, 0], game: null, touched: now, wakeAt: 0, renewed: 0,
  };
}

export const seatOf = (r: Room, uid: number): Player | null => BOTH.find((p) => r.seats[p]?.uid === uid && !r.seats[p]!.gone) ?? null;
const present = (s: Seat | null): s is Seat => s !== null && !s.gone;
/** Nobody left, and nothing still to be saved. */
export const isDone = (r: Room) => !r.seats.some(present) && (!r.game?.over || r.game.saveAt === null);

/* ---- before a match ---- */

export function sit(r: Room, uid: number, card: PlayerCard, now: number): Effect[] {
  if (seatOf(r, uid) !== null) return SHOW;
  if (r.barred.includes(uid)) throw new Refusal('removed');
  if (r.phase !== 'lobby') throw new Refusal('started');
  const free = BOTH.find((p) => !r.seats[p]);
  if (free === undefined) throw new Refusal('full');
  r.seats[free] = newSeat(uid, card, now);
  r.touched = now;
  return SHOW;
}

/** Two strangers from the queue. The match starts by itself, sooner if both press ready. */
export function seatPair(r: Room, pair: [number, PlayerCard][], now: number, pace: Pace) {
  r.seats = [newSeat(...pair[0], now), newSeat(...pair[1], now)];
  r.phase = 'starting';
  r.startsAt = now + pace.found;
}

const hostOnly = (r: Room, p: Player) => {
  if (r.host !== p) throw new Refusal('not_host');
  if (r.phase !== 'lobby') throw new Refusal('started');
};

export function setRules(r: Room, p: Player, rules: Rules, now: number): Effect[] {
  hostOnly(r, p);
  r.rules = rules;
  // whoever said yes to the old rules has to say so again
  r.seats.forEach((s) => s && (s.ready = false));
  r.touched = now;
  return SHOW;
}

export function kick(r: Room, p: Player, now: number): Effect[] {
  hostOnly(r, p);
  const guest = r.seats[other(p)];
  if (!guest) return [];
  r.barred.push(guest.uid);
  r.seats[other(p)] = null;
  r.touched = now;
  return [{ do: 'close', uid: guest.uid, why: 'removed' }, ...SHOW];
}

export function ready(r: Room, p: Player, on: boolean, now: number): Effect[] {
  if (r.phase !== 'lobby' && r.phase !== 'starting') throw new Refusal('started');
  r.seats[p]!.ready = on;
  r.touched = now;
  if (r.phase === 'starting' && !r.friend && r.seats.every((s) => s?.ready)) r.startsAt = Math.min(r.startsAt!, now + 400);
  return SHOW;
}

export function begin(r: Room, p: Player, now: number, pace: Pace): Effect[] {
  hostOnly(r, p);
  const guest = r.seats[other(p)];
  if (!guest?.online || !guest.ready) throw new Refusal('not_ready');
  r.phase = 'starting';
  r.startsAt = now + pace.countdown;
  r.touched = now;
  return SHOW;
}

/* ---- the match ---- */

function deal(r: Room, now: number, pace: Pace): Effect[] {
  const board: Board = { hands: [[1, 1], [1, 1]], turn: r.opener };
  r.game = {
    id: randomUUID(), opener: r.opener, board, log: [], seen: { [positionKey(board)]: 1 }, turns: 0, startedAt: now, endedAt: 0,
    deadline: null, left: pace.turn, idle: [0, 0], over: null, saveAt: null, again: [false, false],
  };
  r.opener = other(r.opener);
  r.phase = 'playing';
  r.startsAt = null;
  r.touched = now;
  r.seats.forEach((s) => s && Object.assign(s, { away: pace.away, ready: false }));
  startClock(r, now + pace.opening, pace);
  return SHOW;
}

/** The clock only runs for players who are online. */
function startClock(r: Room, from: number, pace: Pace) {
  const g = r.game!;
  g.left = pace.turn;
  g.deadline = r.seats[g.board.turn]!.online ? from + pace.turn : null;
}

function finish(r: Room, winner: Player | null, reason: EndReason, now: number) {
  const g = r.game!;
  g.over = { winner, reason, ranked: null, streaks: [0, 0], changes: [0, 0] };
  g.endedAt = now;
  g.deadline = null;
  g.saveAt = now + 5_000;
  r.phase = 'over';
  r.touched = now;
  if (winner !== null) r.series[winner]++;
}

function push(g: Game, entry: LogEntry, board: Board): { winner: Player | null; reason: EndReason } | null {
  g.log.push(entry);
  g.board = board;
  if (entry.m) g.turns++;
  const winner = winnerOf(board);
  if (winner !== null) return { winner, reason: 'knockout' };
  const key = positionKey(board);
  g.seen[key] = (g.seen[key] ?? 0) + 1;
  if (g.seen[key] >= REPEATS) return { winner: null, reason: 'repetition' };
  if (g.turns >= MAX_TURNS) return { winner: null, reason: 'limit' };
  return null;
}

function apply(r: Room, entry: LogEntry & { m: Move }, now: number, pace: Pace): Effect[] {
  const g = r.game!;
  const from = g.log.length;
  let end = push(g, entry, applyMove(g.board, entry.m, r.rules));
  while (!end && !legalMoves(g.board, r.rules).length) {
    end = isDeadlock(g.board, r.rules) ? { winner: null, reason: 'deadlock' } : push(g, { p: g.board.turn, m: null }, passTurn(g.board));
  }
  // give the slower connection time to hear about it, so both screens move together
  const playAt = now + Math.min(MAX_LEAD, Math.max(...r.seats.map((s) => s?.rtt ?? 0)) / 2);
  r.touched = now;
  if (end) finish(r, end.winner, end.reason, now);
  else startClock(r, playAt + pace.settle * (g.log.length - from), pace);
  return [{ do: 'moved', from, playAt }, ...(end ? [{ do: 'record' } as const] : [])];
}

/**
 * A move from a player. `seq` is the number of turns they have seen, so a repeated message
 * changes nothing and a move meant for an older position is refused.
 */
export function move(r: Room, p: Player, game: string, seq: number, m: Move, now: number, pace: Pace): Effect[] {
  const g = r.game;
  if (r.phase !== 'playing' || !g || g.id !== game) {
    if (g?.id === game && g.log[seq]?.p === p && g.log[seq].m && sameMove(g.log[seq].m, m)) return [];
    throw new Refusal('not_playing');
  }
  const taken = g.log[seq];
  if (taken) {
    if (taken.p === p && taken.m && sameMove(taken.m, m)) return [];
    throw new Refusal('too_late');
  }
  if (seq !== g.log.length) throw new Refusal('out_of_step');
  if (g.board.turn !== p) throw new Refusal('not_your_turn');
  if (!legalMoves(g.board, r.rules).some((x) => sameMove(x, m))) throw new Refusal('illegal');
  g.idle[p] = 0;
  return apply(r, { p, m }, now, pace);
}

export function resign(r: Room, p: Player, now: number): Effect[] {
  if (r.phase !== 'playing') throw new Refusal('not_playing');
  finish(r, other(p), 'resigned', now);
  return [...SHOW, { do: 'record' }];
}

/* ---- afterwards ---- */

/** Both want another, both are here and the last result is safe: deal again. */
function maybeAgain(r: Room, now: number, pace: Pace): Effect[] {
  const g = r.game;
  return r.phase === 'over' && g?.again.every(Boolean) && g.saveAt === null && r.seats.every((s) => present(s) && s.online) ? deal(r, now, pace) : SHOW;
}

export function again(r: Room, p: Player, now: number, pace: Pace): Effect[] {
  if (r.phase !== 'over' || !r.game) throw new Refusal('not_playing');
  if (!present(r.seats[other(p)])) throw new Refusal('opponent_left');
  r.game.again[p] = true;
  r.touched = now;
  return maybeAgain(r, now, pace);
}

/** The host takes both players back to the waiting room, to change the rules or wait for somebody else. */
export function backToLobby(r: Room, p: Player, now: number): Effect[] {
  if (r.phase !== 'over' || !r.friend) throw new Refusal('not_playing');
  if (r.host !== p) throw new Refusal('not_host');
  if (r.game?.saveAt) throw new Refusal('busy');
  r.phase = 'lobby';
  r.game = null;
  r.touched = now;
  BOTH.forEach((q) => {
    if (!present(r.seats[q])) r.seats[q] = null;
    else r.seats[q]!.ready = false;
  });
  return SHOW;
}

export function saved(r: Room, game: string, result: Saved, now: number, pace: Pace): Effect[] {
  const g = r.game;
  if (g?.id !== game || !g.over || g.saveAt === null) return [];
  g.saveAt = null;
  g.over.ranked = result.ranked;
  BOTH.forEach((p) => {
    const { wins, losses, draws, rating, streak, change } = result.totals[p];
    g.over!.streaks[p] = streak;
    g.over!.changes[p] = change;
    if (r.seats[p]) Object.assign(r.seats[p]!.card, { wins, losses, draws, rating });
  });
  return maybeAgain(r, now, pace);
}

export function leave(r: Room, p: Player, now: number, why: Closed = 'left'): Effect[] {
  const s = r.seats[p]!;
  const mate = r.seats[other(p)];
  const out: Effect[] = [{ do: 'close', uid: s.uid, why }];
  r.touched = now;
  if (r.phase === 'playing' || r.phase === 'over') {
    const ending = r.phase === 'playing';
    if (ending) finish(r, other(p), 'resigned', now);
    s.gone = true;
    s.online = false;
    if (present(mate)) r.host = other(p);
    return [...out, ...SHOW, ...(ending ? [{ do: 'record' } as const] : [])];
  }
  r.seats[p] = null;
  r.phase = 'lobby';
  r.startsAt = null;
  if (!mate) return out;
  if (!r.friend) {
    // a stranger backed out before the first move: the other one goes back to searching
    r.seats[other(p)] = null;
    return [...out, { do: 'close', uid: mate.uid, why: 'fell_through' }];
  }
  r.host = other(p);
  mate.ready = false;
  return [...out, ...SHOW];
}

/* ---- connections ---- */

export function connect(r: Room, p: Player, now: number, pace: Pace): Effect[] {
  const s = r.seats[p]!;
  if (s.online) return [];
  s.away = Math.max(0, s.away - (now - s.since));
  s.online = true;
  s.since = now;
  r.touched = now;
  const g = r.game;
  // back on the clock with what was left, and never less than a moment to look around
  if (r.phase === 'playing' && g && g.board.turn === p && g.deadline === null) g.deadline = now + Math.max(g.left, Math.min(10_000, pace.turn));
  return maybeAgain(r, now, pace);
}

export function disconnect(r: Room, p: Player, now: number, pace: Pace): Effect[] {
  const s = r.seats[p]!;
  if (!s.online) return [];
  s.online = false;
  s.since = now;
  const g = r.game;
  if (r.phase === 'lobby') s.ready = false;
  if (r.phase === 'playing' && g && g.board.turn === p && g.deadline !== null) {
    g.left = Math.min(pace.turn, Math.max(0, g.deadline - now));
    g.deadline = null;
  }
  return SHOW;
}

export function setRtt(r: Room, p: Player, rtt: number): Effect[] {
  r.seats[p]!.rtt = Math.round(rtt);
  return SHOW;
}

/* ---- time ---- */

/** Losing by staying away leaves the seat in place for a while, so the player can come back to the result. */
const absentSince = (r: Room, s: Seat) => (r.phase === 'over' && r.game ? Math.max(s.since, r.game.endedAt) : s.since);

export function nextWake(r: Room, pace: Pace): number {
  const g = r.game;
  const offline = r.seats.filter((s): s is Seat => present(s) && !s.online);
  const times: number[] = [];
  if (r.phase === 'starting') times.push(r.startsAt!);
  if (r.phase === 'lobby') times.push(r.touched + pace.lobby, ...offline.map((s) => s.since + pace.lobbyAway));
  if (r.phase === 'playing' && g) times.push(...(g.deadline === null ? [] : [g.deadline + pace.late]), ...offline.map((s) => s.since + s.away));
  if (r.phase === 'over') times.push(g?.saveAt ?? r.touched + pace.after, ...offline.map((s) => absentSince(r, s) + pace.lobbyAway));
  return Math.min(...times);
}

/** Whatever has come due: a start, a clock, a player who did not come back, an unused room. */
export function tick(r: Room, now: number, pace: Pace): Effect[] {
  const g = r.game;
  const missing = (limit: (s: Seat) => number) => BOTH.find((p) => present(r.seats[p]) && !r.seats[p]!.online && now >= absentSince(r, r.seats[p]!) + limit(r.seats[p]!));

  if (isDone(r)) return [{ do: 'keep' }]; // left behind by a server that stopped halfway
  if (r.phase === 'starting' && now >= r.startsAt!) {
    const away = BOTH.find((p) => !r.seats[p]!.online);
    return away === undefined ? deal(r, now, pace) : leave(r, away, now);
  }
  if (r.phase === 'playing' && g) {
    const away = missing((s) => s.away);
    if (away !== undefined) {
      finish(r, other(away), 'abandoned', now);
      return [...SHOW, { do: 'record' }];
    }
    if (g.deadline !== null && now >= g.deadline + pace.late) {
      const p = g.board.turn;
      if (++g.idle[p] >= MAX_IDLE) {
        finish(r, other(p), 'timeout', now);
        return [...SHOW, { do: 'record' }];
      }
      const options = legalMoves(g.board, r.rules);
      return apply(r, { p, m: options[randomInt(options.length)], auto: true }, now, pace);
    }
  }
  if (r.phase === 'over' && g?.saveAt && now >= g.saveAt) {
    g.saveAt = now + 10_000;
    return [{ do: 'record' }];
  }
  if (r.phase === 'lobby' || r.phase === 'over') {
    const away = missing(() => pace.lobbyAway);
    if (away !== undefined) return leave(r, away, now, 'expired');
    if (now >= r.touched + (r.phase === 'lobby' ? pace.lobby : pace.after) && !g?.saveAt) {
      const out = r.seats.filter(present).map((s): Effect => ({ do: 'close', uid: s.uid, why: 'expired' }));
      r.seats = [null, null];
      return out;
    }
  }
  return [];
}

/* ---- what a player gets to see ---- */

const turned = (board: Board, me: Player): Board => (me === 0 ? board : { hands: [board.hands[1], board.hands[0]], turn: other(board.turn) });
const facing = (me: Player) => (p: Player): Player => (me === 0 ? p : other(p));

export function overFor(g: Game, me: Player): Over | null {
  if (!g.over) return null;
  const { winner, reason, ranked, streaks, changes } = g.over;
  return { winner: winner === null ? null : facing(me)(winner), reason, ranked, streak: streaks[me], change: changes[me] };
}
export const entriesFor = (g: Game, me: Player, from = 0): LogEntry[] => g.log.slice(from).map((e) => ({ ...e, p: facing(me)(e.p) }));
export const boardFor = (g: Game, me: Player) => turned(g.board, me);

export function viewFor(r: Room, me: Player, pace: Pace): RoomView {
  const seat = (s: Seat | null): SeatView | null =>
    s && { card: s.card, ready: s.ready, online: s.online, backBy: r.phase === 'playing' && !s.online ? s.since + s.away : null, rtt: s.rtt, gone: s.gone };
  const g = r.game;
  return {
    id: r.id, v: r.v, friend: r.friend, code: r.code, rules: r.rules, host: facing(me)(r.host),
    seats: [seat(r.seats[me])!, seat(r.seats[other(me)])],
    phase: r.phase, startsAt: r.startsAt, turnMs: pace.turn,
    series: me === 0 ? r.series : [r.series[1], r.series[0]],
    game: g && {
      id: g.id, opener: facing(me)(g.opener), startedAt: g.startedAt, board: boardFor(g, me), log: entriesFor(g, me), deadline: g.deadline,
      over: overFor(g, me), again: me === 0 ? g.again : [g.again[1], g.again[0]],
    },
  };
}
