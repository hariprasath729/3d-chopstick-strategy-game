/** Everything the browser and the server agree on. Both sides import this file. */
import type { Board, EndReason, Move, Player, Rules, Variant } from '../game/rules';

/** What other players may see of an account. */
export interface PlayerCard {
  /** Public player ID, safe to share. */
  id: string;
  name: string;
  /** ISO 3166 code. */
  country: string;
  /** Path of the picture, or null for the drawn initial. */
  avatar: string | null;
  /** One of the built-in avatars. Used before an uploaded picture is chosen. */
  defaultAvatar?: number;
  /** Temporary players never affect ratings or leaderboard totals. */
  guest?: boolean;
  /** Colour of this player's hands on the table. */
  tone: number;
  wins: number;
  losses: number;
  draws: number;
  /** Elo rating, moved by matches from Play online. */
  rating: number;
}

/** Your own account. */
export interface Me extends PlayerCard {
  email: string | null;
  /** Matchmaking only: what the leaderboard counts. */
  ranked: { wins: number; losses: number; draws: number; streak: number; best: number };
  hasPassword: boolean;
  hasGoogle: boolean;
  /** Whether strangers may send friend requests. */
  openRequests: boolean;
  since: string;
}

export interface LogEntry {
  p: Player;
  /** Null when the player had no legal move and the turn passed. */
  m: Move | null;
  /** The clock ran out and the server moved for them. */
  auto?: true;
}

export interface Over {
  winner: Player | null;
  reason: EndReason;
  /** Whether it counts for the leaderboard. Null until the result has been saved. */
  ranked: boolean | null;
  /** Your winning streak after this match. */
  streak: number;
  /** What this match did to your rating. */
  change: number;
}

export interface GameView {
  id: string;
  opener: Player;
  startedAt: number;
  board: Board;
  log: LogEntry[];
  /** Server time at which the turn clock runs out. Null while the player to move is offline. */
  deadline: number | null;
  over: Over | null;
  /** Who has asked for a rematch. */
  again: [boolean, boolean];
}

export interface SeatView {
  card: PlayerCard;
  ready: boolean;
  online: boolean;
  /** Offline players lose the match at this server time. */
  backBy: number | null;
  /** Round trip to the server in ms, null until measured. */
  rtt: number | null;
  /** Left for good. Kept so the result screen still knows who it was. */
  gone: boolean;
}

/** A room as one player sees it: index 0 is always the reader, 1 the opponent. */
export interface RoomView {
  id: string;
  /** Grows with every change, so a late message can never undo a newer one. */
  v: number;
  friend: boolean;
  code: string | null;
  rules: Rules;
  host: Player;
  seats: [SeatView, SeatView | null];
  phase: 'lobby' | 'starting' | 'playing' | 'over';
  startsAt: number | null;
  turnMs: number;
  /** Matches won in this room. */
  series: [number, number];
  game: GameView | null;
}

/** One or more turns, sent to both players at the same moment. */
export interface Moved {
  id: string;
  v: number;
  game: string;
  /** Position of the first entry in the log. */
  from: number;
  entries: LogEntry[];
  /** The board after these entries, to check against. */
  board: Board;
  /** Server time at which both screens should start the animation. */
  playAt: number;
  deadline: number | null;
  over: Over | null;
}

export type Closed = 'left' | 'removed' | 'expired' | 'fell_through';
export interface Hello {
  now: number;
  online: number;
  room: RoomView | null;
}

export type Refused =
  | 'bad_request' | 'broken' | 'busy' | 'friend_busy' | 'friend_offline' | 'full' | 'illegal' | 'no_links' | 'no_room' | 'not_friends' | 'not_host' | 'not_playing' | 'not_ready'
  | 'not_your_turn' | 'offline' | 'opponent_left' | 'out_of_step' | 'removed' | 'slow_down' | 'started' | 'timeout' | 'too_late';
export type Reply<T = unknown> = { ok: true; data: T } | { ok: false; error: Refused };

/** Things worth saying without typing. */
export const LINES = {
  hello: 'Hello!',
  luck: 'Good luck',
  nice: 'Nice move',
  wow: 'Didn’t see that coming',
  oops: 'Oops',
  moment: 'Let me think',
  thanks: 'Thanks',
  gg: 'Good game',
  again: 'One more?',
  bye: 'I have to go',
} as const;
export const EMOTES = { wave: '👋', smile: '😄', laugh: '😂', shock: '😮', cry: '😭', think: '🤔', clap: '👏', fire: '🔥' } as const;
export type Word = keyof typeof LINES | keyof typeof EMOTES;
export const wordText = (w: Word): string => (w in LINES ? LINES[w as keyof typeof LINES] : EMOTES[w as keyof typeof EMOTES]);
export const isEmote = (w: Word) => w in EMOTES;

/** One of the above, or something typed. The server cleans typed text before anybody else sees it. */
export type Message = { word: Word } | { text: string };
export const messageText = (m: Message) => ('word' in m ? wordText(m.word) : m.text);
export const CHAT_LENGTH = 120;

export const VARIANT_BITS: Record<Variant, number> = { rollover: 1, cutoff: 2, exact: 4 };
export const CODE_LENGTH = 6;
export const REPORT_REASONS = { chat: 'Offensive messages', name: 'Offensive name', picture: 'Offensive picture', cheating: 'Playing unfairly' } as const;
export type ReportReason = keyof typeof REPORT_REASONS;

/* ---- what the web pages of the account system exchange ---- */

export type Period = 'week' | 'month' | 'all';
export interface RankRow {
  rank: number;
  id: string;
  name: string;
  country: string;
  avatar: string | null;
  rating: number;
  wins: number;
  losses: number;
  draws: number;
  /** Longest winning streak within the period. */
  best: number;
  online: boolean;
}
export interface Ranking {
  rows: RankRow[];
  me: RankRow | null;
}
export interface PastMatch {
  id: string;
  opponent: { id: string; name: string; country: string; avatar: string | null; defaultAvatar?: number; online: boolean };
  result: 'win' | 'loss' | 'draw';
  reason: EndReason;
  variant: Variant;
  friend: boolean;
  ranked: boolean;
  /** What it did to your rating. */
  change: number;
  turns: number;
  endedAt: string;
}
export interface Status {
  online: number;
  googleClientId: string | null;
}

export interface FriendList {
  friends: { card: PlayerCard; online: boolean }[];
  /** Waiting for your answer, and waiting for theirs. */
  incoming: PlayerCard[];
  outgoing: PlayerCard[];
}
/** A friend has a room open and wants you in it. */
export interface Invitation {
  from: PlayerCard;
  code: string;
  rules: Rules;
}

/** Everybody starts at level 1. A win is three steps, any other finished match one, and every level takes three steps more than the last. */
export const levelOf = (p: { wins: number; losses: number; draws: number }) => Math.floor((1 + Math.sqrt(1 + (8 * (3 * p.wins + p.losses + p.draws)) / 3)) / 2);

/** Percentage of decided matches won, or null before the first one. */
export const winRate = (wins: number, losses: number) => (wins + losses ? Math.round((wins / (wins + losses)) * 100) : null);

/**
 * Adds a `moved` message to the room we already know. Returns null when a message in between
 * went missing, in which case the caller asks the server for the whole room again.
 */
export function merge(room: RoomView, m: Moved): RoomView | null {
  const g = room.game;
  if (m.id !== room.id || m.v <= room.v) return room;
  if (!g || g.id !== m.game || m.from > g.log.length) return null;
  return {
    ...room,
    v: m.v,
    phase: m.over ? 'over' : room.phase,
    series: m.over && m.over.winner !== null && !g.over ? (m.over.winner === 0 ? [room.series[0] + 1, room.series[1]] : [room.series[0], room.series[1] + 1]) : room.series,
    game: { ...g, log: [...g.log.slice(0, m.from), ...m.entries], board: m.board, deadline: m.deadline, over: m.over },
  };
}
