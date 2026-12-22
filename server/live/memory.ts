import type { Room } from '../room';
import type { Live, Ticket } from './types';

interface Dated<T> {
  value: T;
  until: number;
}

/** For a single server. Matches in progress are lost when the process stops. */
export class MemoryLive implements Live {
  private readonly rooms = new Map<string, Room>();
  private readonly codes = new Map<string, string>();
  private readonly where = new Map<number, string>();
  private readonly here = new Map<number, string>();
  private readonly tickets = new Map<number, Ticket>();
  private readonly notes = new Map<string, Dated<string>>();
  private readonly lists = new Map<string, Dated<string[]>>();
  private readonly hits = new Map<string, Dated<number>>();
  private readonly cleaner = setInterval(() => {
    const now = Date.now();
    for (const m of [this.notes, this.lists, this.hits]) for (const [k, d] of m) if (d.until <= now) m.delete(k);
  }, 60_000).unref();

  async room(id: string) {
    const r = this.rooms.get(id);
    return r ? structuredClone(r) : null;
  }
  async save(room: Room, was: number) {
    if ((this.rooms.get(room.id)?.v ?? 0) !== was) return false;
    this.rooms.set(room.id, structuredClone(room));
    return true;
  }
  async drop(room: Room) {
    this.rooms.delete(room.id);
    if (room.code && this.codes.get(room.code) === room.id) this.codes.delete(room.code);
    for (const s of room.seats) if (s) await this.releasePlayer(s.uid, room.id);
  }
  async forget() {}
  async due(now: number) {
    return [...this.rooms.values()].filter((r) => r.wakeAt <= now).map((r) => r.id);
  }

  async claimCode(code: string, roomId: string) {
    if (this.codes.has(code)) return false;
    this.codes.set(code, roomId);
    return true;
  }
  async roomByCode(code: string) {
    return this.codes.get(code) ?? null;
  }

  async claimPlayer(uid: number, roomId: string) {
    const now = this.where.get(uid);
    if (now && now !== roomId && this.rooms.has(now)) return false;
    this.where.set(uid, roomId);
    return true;
  }
  async roomOf(uid: number) {
    return this.where.get(uid) ?? null;
  }
  async releasePlayer(uid: number, roomId: string) {
    if (this.where.get(uid) === roomId) this.where.delete(uid);
  }

  async arrive(uid: number, socketId: string) {
    this.here.set(uid, socketId);
  }
  async beat() {}
  async depart(uid: number, socketId: string) {
    if (this.here.get(uid) !== socketId) return false;
    this.here.delete(uid);
    return true;
  }
  async isHere(uid: number) {
    return this.here.has(uid);
  }
  async countOnline() {
    return this.here.size;
  }
  async whoIsOnline(uids: number[]) {
    return new Set(uids.filter((u) => this.here.has(u)));
  }
  async tidy() {}

  async enqueue(t: Ticket) {
    this.tickets.set(t.uid, t);
  }
  async dequeue(uid: number) {
    this.tickets.delete(uid);
  }
  async pair(now: number, avoidMs: number): Promise<[Ticket, Ticket] | null> {
    const line = [...this.tickets.values()].filter((t) => this.here.has(t.uid)).sort((a, b) => a.at - b.at);
    for (let i = 0; i < line.length; i++)
      for (let j = i + 1; j < line.length; j++) {
        const [a, b] = [line[i], line[j]];
        if (!(a.mask & b.mask)) continue;
        if ((a.avoid === b.uid || b.avoid === a.uid) && now - b.at < avoidMs) continue;
        this.tickets.delete(a.uid);
        this.tickets.delete(b.uid);
        return [a, b];
      }
    return null;
  }

  async hit(key: string, windowMs: number) {
    const now = Date.now();
    const d = this.hits.get(key);
    if (d && d.until > now) return ++d.value;
    this.hits.set(key, { value: 1, until: now + windowMs });
    return 1;
  }
  async stash(key: string, value: string, ms: number) {
    this.notes.set(key, { value, until: Date.now() + ms });
  }
  async peek(key: string) {
    const d = this.notes.get(key);
    return d && d.until > Date.now() ? d.value : null;
  }
  async take(key: string) {
    const v = await this.peek(key);
    this.notes.delete(key);
    return v;
  }
  async append(key: string, line: string, keep: number, ms: number) {
    this.lists.set(key, { value: [...(await this.list(key)), line].slice(-keep), until: Date.now() + ms });
  }
  async list(key: string) {
    const d = this.lists.get(key);
    return d && d.until > Date.now() ? d.value : [];
  }
  async close() {
    clearInterval(this.cleaner);
  }
}
