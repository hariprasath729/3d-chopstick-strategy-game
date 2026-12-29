import { randomInt } from 'node:crypto';
import type { Server } from 'socket.io';
import { other, type Move, type Player, type Rules, type Side, type Variant } from '../src/game/rules';
import { VARIANT_BITS, type Invitation, type Message, type Moved, type ReportReason, type RoomView } from '../src/online/protocol';
import { cards } from './accounts';
import type { Db } from './db';
import { friendId } from './friends';
import type { Live, Ticket } from './live/types';
import { cleanChat, newRoomCode } from './names';
import * as room from './room';
import { Refusal, type Effect, type Pace, type Room } from './room';
import { recordMatch } from './stats';

export const channel = (uid: number) => `user:${uid}`;

/** Carries requests to rooms and what happened back to the players. */
export class Rooms {
  /**
   * The next deadline of every room this server was the last to change: a turn clock, a start, an
   * absence. Each is kept as a timer here, so that the shared store never has to be polled. If this
   * server disappears, `rescue` on another one picks them up.
   */
  private readonly alarms = new Map<string, NodeJS.Timeout>();
  /**
   * The same rooms as this server last stored them, and who sits where. Saves the way to the store
   * and back before every move. Should another server have changed one since, `save` turns the
   * change down and it is worked out again from the stored room.
   */
  private readonly copies = new Map<string, Room>();
  private readonly places = new Map<number, string>();
  private readonly errands = new Set<NodeJS.Timeout>();
  private closed = false;

  constructor(
    private readonly live: Live,
    private readonly db: Db,
    private readonly io: Server,
    private readonly pace: Pace,
  ) {}

  /**
   * Takes a room, lets `step` change it, and stores it only if nobody else has changed it in the
   * meantime; otherwise starts over with the newer one. Two requests arriving together are
   * therefore handled one after the other, on one server or many.
   */
  private async change(id: string, step: (r: Room, now: number) => Effect[]): Promise<Room | null> {
    for (let tries = 0; tries < 100; tries++) {
      const copy = tries ? undefined : this.copies.get(id);
      const r = copy ? structuredClone(copy) : await this.live.room(id);
      if (!r) {
        this.hush(id);
        await this.live.forget(id);
        return null;
      }
      const was = r.v;
      let effects: Effect[];
      try {
        effects = step(r, Date.now());
      } catch (e) {
        if (copy) continue; // nobody is turned away on the word of a copy
        throw e;
      }
      if (!effects.length) {
        if (copy) continue;
        return r;
      }
      r.v = was + 1;
      r.wakeAt = room.nextWake(r, this.pace);
      if (!(await this.live.save(r, was))) continue;
      this.watch(r);
      await this.perform(r, effects);
      return r;
    }
    throw new Error(`Room ${id} never came free`);
  }

  /* ---- deadlines ---- */

  /** This room is no longer ours to look after. */
  private hush(id: string) {
    clearTimeout(this.alarms.get(id));
    this.alarms.delete(id);
    this.copies.get(id)?.seats.forEach((s) => s && this.places.get(s.uid) === id && this.places.delete(s.uid));
    this.copies.delete(id);
  }

  private watch(r: Room, soonest = 2) {
    if (this.closed) return;
    clearTimeout(this.alarms.get(r.id));
    this.copies.set(r.id, r);
    this.alarms.set(r.id, setTimeout(() => void this.wake(r.id, r.v), Math.max(soonest, r.wakeAt - Date.now() + 2)));
  }

  private async wake(id: string, v: number) {
    this.alarms.delete(id);
    try {
      const r = await this.change(id, (now, at) => room.tick(now, at, this.pace));
      // it was early: try again soon. Or another server has taken the room over: let go of it
      if (r && r.v === v) this.watch(r, 100);
      else if (!this.alarms.has(id)) this.hush(id);
    } catch (e) {
      if (this.closed) return;
      console.error('Deadline:', e);
      this.alarms.set(id, setTimeout(() => void this.wake(id, v), 1_000));
    }
  }

  /** Rooms whose deadline passed a while ago without anything happening: their server is gone. */
  async rescue() {
    const late = await this.live.due(Date.now() - 1_500);
    for (const id of late) if (!this.alarms.has(id)) await this.change(id, (r, now) => room.tick(r, now, this.pace)).catch((e) => console.error('Rescue:', e));
    await this.pairUp();
  }

  private later(ms: number, work: () => Promise<unknown>) {
    if (this.closed) return;
    const t = setTimeout(() => {
      this.errands.delete(t);
      work().catch((e) => this.closed || console.error('Rooms:', e));
    }, ms);
    this.errands.add(t);
  }

  close() {
    this.closed = true;
    for (const t of [...this.alarms.values(), ...this.errands]) clearTimeout(t);
    for (const m of [this.alarms, this.copies, this.places]) m.clear();
  }

  /* ---- telling the players ---- */

  private tell(uid: number, event: string, ...args: unknown[]) {
    this.io.to(channel(uid)).emit(event, ...args);
  }

  private async perform(r: Room, effects: Effect[]) {
    const here = ([0, 1] as const).filter((p) => r.seats[p] && !r.seats[p]!.gone);
    for (const e of effects) {
      if (e.do === 'show') for (const p of here) this.tell(r.seats[p]!.uid, 'room', room.viewFor(r, p, this.pace));
      if (e.do === 'moved') {
        const g = r.game!;
        for (const p of here) {
          const m: Moved = { id: r.id, v: r.v, game: g.id, from: e.from, entries: room.entriesFor(g, p, e.from), board: room.boardFor(g, p), playAt: e.playAt, deadline: g.deadline, over: room.overFor(g, p) };
          this.tell(r.seats[p]!.uid, 'moved', m);
        }
      }
      if (e.do === 'close') {
        await this.live.releasePlayer(e.uid, r.id);
        this.tell(e.uid, 'room', null, e.why);
      }
      if (e.do === 'record') void this.record(r);
    }
    if (room.isDone(r)) {
      this.hush(r.id);
      await this.live.drop(r);
    }
  }

  private async record(r: Room) {
    const g = r.game!;
    const [a, b] = r.seats.map((s) => s!.uid);
    try {
      const result = await recordMatch(this.db, {
        id: g.id, users: [a, b], players: [r.seats[0]!.card, r.seats[1]!.card], winner: g.over!.winner, reason: g.over!.reason, friend: r.friend, rules: r.rules,
        turns: g.turns, log: g.log, startedAt: g.startedAt, endedAt: g.endedAt,
      });
      await Promise.all([this.live.stash(`last:${a}`, String(b), 600_000), this.live.stash(`last:${b}`, String(a), 600_000)]);
      await this.change(r.id, (now, at) => room.saved(now, g.id, result, at, this.pace));
    } catch (e) {
      // the room keeps the result and tick() tries again
      if (!this.closed) console.error(`Match ${g.id} not saved yet:`, e);
    }
  }

  /* ---- finding a match ---- */

  async search(uid: number, mask: number, tone: number) {
    if (await this.current(uid)) throw new Refusal('busy');
    const avoid = await this.live.peek(`last:${uid}`);
    await this.live.enqueue({ uid, mask, tone, avoid: avoid ? Number(avoid) : null, at: Date.now() });
    await this.pairUp();
    // two who have just played are kept apart for a moment, so look once more after that
    this.later(this.pace.avoid + 50, () => this.pairUp());
  }

  stopSearch(uid: number) {
    return this.live.dequeue(uid);
  }

  /** Whoever joins the queue triggers this, so a possible pair is found by the second of the two. */
  private async pairUp() {
    for (;;) {
      const pair = await this.live.pair(Date.now(), this.pace.avoid);
      if (!pair) return;
      await this.introduce(pair);
    }
  }

  private async introduce(pair: [Ticket, Ticket]) {
    const [a, b] = pair;
    const known = await cards(this.db, [a.uid, b.uid]).catch(async (e) => {
      // they have left the queue already: put them back before giving up
      await Promise.all(pair.map((t) => this.live.enqueue(t)));
      this.later(2_000, () => this.pairUp());
      throw e;
    });
    const shared = (Object.keys(VARIANT_BITS) as Variant[]).filter((v) => a.mask & b.mask & VARIANT_BITS[v]);
    const now = Date.now();
    const r = room.newRoom(false, null, { variant: shared[randomInt(shared.length)], sacrifice: true }, now);
    if (known.size < 2) return; // an account was closed a moment ago
    room.seatPair(r, pair.map((t) => [t.uid, { ...known.get(t.uid)!, tone: t.tone }]), now, this.pace);
    await this.store(r);
    const claims = await Promise.all(pair.map((t) => this.live.claimPlayer(t.uid, r.id)));
    if (!claims.every(Boolean)) {
      // one of them slipped into a friend's room: the other keeps their place in the queue
      this.hush(r.id);
      await this.live.drop(r);
      for (const [i, t] of pair.entries()) if (claims[i]) await this.live.enqueue(t);
      return;
    }
    await this.perform(r, [{ do: 'show' }]);
    // somebody may have hung up while we were busy
    await Promise.all(pair.map((t) => this.presence(t.uid)));
  }

  /** Puts a new room in the store. Players are linked to it only after that, never to a room that is not there yet. */
  private async store(r: Room) {
    r.v = 1;
    r.wakeAt = room.nextWake(r, this.pace);
    await this.live.save(r, 0);
    this.watch(r);
  }

  /* ---- friend rooms ---- */

  private async card(uid: number, tone: number) {
    const c = (await cards(this.db, [uid])).get(uid);
    if (!c) throw new Refusal('broken');
    return { ...c, tone };
  }

  async create(uid: number, rules: Rules, tone: number) {
    if (await this.current(uid)) throw new Refusal('busy');
    const [card] = await Promise.all([this.card(uid, tone), this.live.dequeue(uid)]);
    const now = Date.now();
    for (;;) {
      const r = room.newRoom(true, newRoomCode(), rules, now);
      if (!(await this.live.claimCode(r.code!, r.id))) continue;
      room.sit(r, uid, card, now);
      await this.store(r);
      if (!(await this.live.claimPlayer(uid, r.id))) {
        this.hush(r.id);
        await this.live.drop(r);
        throw new Refusal('busy');
      }
      return this.perform(r, [{ do: 'show' }]);
    }
  }

  async join(uid: number, code: string, tone: number) {
    // six digits can be guessed, but not at this rate
    if ((await this.live.hit(`join:${uid}`, 60_000)) > 12) throw new Refusal('slow_down');
    const id = await this.live.roomByCode(code);
    if (!id) throw new Refusal('no_room');
    if ((await this.live.roomOf(uid)) !== id && (await this.current(uid))) throw new Refusal('busy');
    const [card] = await Promise.all([this.card(uid, tone), this.live.dequeue(uid)]);
    if (!(await this.live.claimPlayer(uid, id))) throw new Refusal('busy');
    try {
      if (!(await this.change(id, (r, now) => room.sit(r, uid, card, now)))) throw new Refusal('no_room');
    } catch (e) {
      const r = await this.live.room(id);
      if (!r || room.seatOf(r, uid) === null) await this.live.releasePlayer(uid, id);
      throw e;
    }
  }

  /** Puts an invitation on a friend's screen, wherever in the game they are. */
  async invite(uid: number, playerId: string) {
    if ((await this.live.hit(`invite:${uid}`, 60_000)) > 10) throw new Refusal('slow_down');
    const c = await this.current(uid);
    if (!c?.r.friend || c.r.phase !== 'lobby') throw new Refusal('no_room');
    if (c.r.seats[other(c.p)]) throw new Refusal('full');
    const friend = await friendId(this.db, uid, playerId);
    if (friend === null) throw new Refusal('not_friends');
    if (!(await this.live.isHere(friend, Date.now()))) throw new Refusal('friend_offline');
    if (await this.current(friend)) throw new Refusal('friend_busy');
    // whoever is asked back is welcome again
    if (c.r.barred.includes(friend)) await this.change(c.r.id, (r) => ((r.barred = r.barred.filter((b) => b !== friend)), [{ do: 'keep' }]));
    this.tell(friend, 'invited', { from: c.r.seats[c.p]!.card, code: c.r.code!, rules: c.r.rules } satisfies Invitation);
  }

  /* ---- inside a room ---- */

  /** The room this player is in, or null. Cleans up links to rooms that no longer exist. */
  private async current(uid: number): Promise<{ r: Room; p: Player } | null> {
    const id = await this.live.roomOf(uid);
    if (!id) return null;
    const r = await this.live.room(id);
    const p = r && room.seatOf(r, uid);
    if (r && p !== null) return { r, p: p as Player };
    await this.live.releasePlayer(uid, id);
    return null;
  }

  /** The same from this server's own copy, for things that happen all the time. Asks the store when `good` finds the copy wanting. */
  private async seat(uid: number, good: (c: { r: Room; p: Player }) => unknown): Promise<{ r: Room; p: Player } | null> {
    const r = this.copies.get(this.places.get(uid) ?? '');
    const p = r ? room.seatOf(r, uid) : null;
    return r && p !== null && good({ r, p }) ? { r, p } : this.current(uid);
  }

  async view(uid: number): Promise<RoomView | null> {
    const c = await this.current(uid);
    return c && room.viewFor(c.r, c.p, this.pace);
  }

  private async act(uid: number, step: (r: Room, p: Player, now: number) => Effect[]) {
    // first where we remember them, then where the store says they are
    for (const id of [this.places.get(uid), null]) {
      const place = id === null ? ((await this.current(uid))?.r.id ?? null) : id;
      if (!place) continue;
      let seated = false;
      await this.change(place, (r, now) => {
        const p = room.seatOf(r, uid);
        seated = p !== null;
        return p === null ? [] : step(r, p, now);
      });
      if (seated) return void this.places.set(uid, place);
      this.places.delete(uid);
    }
    throw new Refusal('no_room');
  }

  move = (uid: number, game: string, seq: number, m: Move) => this.act(uid, (r, p, now) => room.move(r, p, game, seq, m, now, this.pace));
  ready = (uid: number, on: boolean) => this.act(uid, (r, p, now) => room.ready(r, p, on, now));
  setRules = (uid: number, rules: Rules) => this.act(uid, (r, p, now) => room.setRules(r, p, rules, now));
  begin = (uid: number) => this.act(uid, (r, p, now) => room.begin(r, p, now, this.pace));
  kick = (uid: number) => this.act(uid, (r, p, now) => room.kick(r, p, now));
  resign = (uid: number) => this.act(uid, (r, p, now) => room.resign(r, p, now));
  again = (uid: number) => this.act(uid, (r, p, now) => room.again(r, p, now, this.pace));
  backToLobby = (uid: number) => this.act(uid, (r, p, now) => room.backToLobby(r, p, now));
  leave = (uid: number) => this.act(uid, (r, p, now) => room.leave(r, p, now));

  async rtt(uid: number, ms: number) {
    if (await this.seat(uid, () => true)) await this.act(uid, (r, p) => room.setRtt(r, p, ms)).catch(() => {});
  }

  /* ---- talking ---- */

  /** Returns the message the way the other player sees it, so both screens show the same words. */
  async say(uid: number, message: Message): Promise<Message> {
    if ((await this.live.hit(`say:${uid}`, 8_000)) > 4) throw new Refusal('slow_down');
    const c = await this.seat(uid, (s) => s.r.seats[other(s.p)]);
    const mate = c?.r.seats[other(c.p)];
    if (!mate || mate.gone) throw new Refusal('opponent_left');
    let out = message;
    if ('text' in message) {
      const text = cleanChat(message.text);
      if (text === null) throw new Refusal('no_links');
      if (!text) throw new Refusal('bad_request');
      out = { text };
      // kept for an hour as they were typed, in case somebody reports them
      await this.live.append(`chat:${c.r.id}`, JSON.stringify({ by: uid, text: message.text, at: Date.now() }), 30, 3_600_000);
    }
    this.tell(mate.uid, 'said', out);
    return out;
  }

  /** Shows the opponent which hand is being picked up. Worth nothing late, so it may get lost. */
  async aim(uid: number, side: Side | null) {
    const mine = ({ r, p }: { r: Room; p: Player }) => r.phase === 'playing' && r.game!.board.turn === p;
    const c = await this.seat(uid, mine);
    if (!c || !mine(c)) return;
    this.io.to(channel(c.r.seats[other(c.p)]!.uid)).volatile.emit('aim', side);
  }

  async report(uid: number, reason: ReportReason) {
    const c = await this.current(uid);
    const mate = c?.r.seats[other(c.p)];
    if (!mate) throw new Refusal('opponent_left');
    if (c.r.seats.some((s) => s?.card.guest)) throw new Refusal('bad_request');
    if ((await this.live.hit(`report:${uid}`, 86_400_000)) > 20) throw new Refusal('slow_down');
    const chat = (await this.live.list(`chat:${c.r.id}`)).map((line) => JSON.parse(line));
    await this.db.query('insert into reports (reporter_id, reported_id, match_id, reason, chat) values ($1, $2, $3, $4, $5)', [uid, mate.uid, c.r.game?.id ?? null, reason, chat.length ? JSON.stringify(chat) : null]);
  }

  /* ---- comings and goings ---- */

  /** Makes the room agree with whether the player is connected, even if that changes while we look. */
  async presence(uid: number): Promise<RoomView | null> {
    for (let i = 0; i < 5; i++) {
      const id = await this.live.roomOf(uid);
      if (!id) return void this.places.delete(uid), null;
      this.places.set(uid, id);
      const here = await this.live.isHere(uid, Date.now());
      const r = await this.change(id, (r, now) => {
        const p = room.seatOf(r, uid);
        if (p === null) return [];
        return here ? room.connect(r, p, now, this.pace) : room.disconnect(r, p, now, this.pace);
      });
      // after a crash nobody may be watching the clock of the room they return to
      if (r && !room.isDone(r) && !this.alarms.has(id)) this.watch(r);
      if ((await this.live.isHere(uid, Date.now())) === here) break;
    }
    return this.view(uid);
  }
}
