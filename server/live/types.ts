import type { Room } from '../room';

export interface Ticket {
  uid: number;
  /** Rule variants this player accepts, as VARIANT_BITS. */
  mask: number;
  tone: number;
  /** Last opponent, skipped for a few seconds in case somebody else is waiting. */
  avoid: number | null;
  at: number;
}

/** Players of a server that has not been heard from for this long count as offline. */
export const HEARTBEAT_LIMIT = 100_000;

/**
 * State that changes by the second: running matches, the queue, who is connected.
 * Kept in this process, or in Redis so that several servers can share it.
 *
 * Hosted Redis is paid per command, so nothing in here may be called on a short timer.
 */
export interface Live {
  room(id: string): Promise<Room | null>;
  /** Stores the room only if it is still at version `was`. 0 for a new one. */
  save(room: Room, was: number): Promise<boolean>;
  /** Removes a room, its code and its players' links to it. */
  drop(room: Room): Promise<void>;
  /** The room is gone but was still on the list of deadlines. */
  forget(id: string): Promise<void>;
  /** Rooms whose `wakeAt` has passed. */
  due(now: number): Promise<string[]>;

  claimCode(code: string, roomId: string): Promise<boolean>;
  roomByCode(code: string): Promise<string | null>;

  /** A player can be in one room at a time. False if they are still in another. */
  claimPlayer(uid: number, roomId: string): Promise<boolean>;
  roomOf(uid: number): Promise<string | null>;
  releasePlayer(uid: number, roomId: string): Promise<void>;

  arrive(uid: number, socketId: string, now: number): Promise<void>;
  /** Everybody connected to this server is still here. */
  beat(uids: number[], now: number): Promise<void>;
  /** False when a newer connection has taken over. */
  depart(uid: number, socketId: string): Promise<boolean>;
  isHere(uid: number, now: number): Promise<boolean>;
  countOnline(now: number): Promise<number>;
  whoIsOnline(uids: number[], now: number): Promise<Set<number>>;
  /** Clears out players whose server vanished without a word. */
  tidy(now: number): Promise<void>;

  enqueue(ticket: Ticket): Promise<void>;
  dequeue(uid: number): Promise<void>;
  /** Takes the two people who have waited longest and can play each other, or nobody. */
  pair(now: number, avoidMs: number): Promise<[Ticket, Ticket] | null>;

  /** Counts an event and returns how many there have been in the current window. */
  hit(key: string, windowMs: number): Promise<number>;
  stash(key: string, value: string, ms: number): Promise<void>;
  peek(key: string): Promise<string | null>;
  take(key: string): Promise<string | null>;
  /** A short list that keeps only its last few lines. */
  append(key: string, line: string, keep: number, ms: number): Promise<void>;
  list(key: string): Promise<string[]>;
  close(): Promise<void>;
}
