import { sound } from '../audio/Sound';
import { REPEATS, applyMove, passTurn, positionKey, type Board, type Move, type Player, type Side } from '../game/rules';
import { Table, type Snapshot } from '../game/Table';
import { POINTS, tell } from '../game/tell';
import { handId } from '../scene/types';
import type { GameView, LogEntry, Over, RoomView } from './protocol';

/** What the match needs from the connection. */
export interface Link {
  /** The server's clock. */
  now(): number;
  /** Rejects when the server refuses or does not answer. */
  send(event: string, data?: object): Promise<unknown>;
  /** Ask for the whole room again. */
  refresh(): void;
}

/** Sitting down and seeing who goes first, before the first turn opens. */
const OPENING = 1900;
const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
const pause = (ms: number) => new Promise<void>((r) => window.setTimeout(r, ms));

/**
 * A match refereed by the server. A chosen move is only a request: nothing changes on the table
 * until the server has sent it back, to both players at once. Everything shown here is worked out
 * from the server's log, so a player who reloads or reconnects ends up with the same history and score.
 */
export class OnlineMatch extends Table {
  private room: RoomView | null = null;
  private game = '';
  /** Turns of the log taken in so far, and the ones still to be shown. */
  private heard = 0;
  private queue: { entry: LogEntry; playAt: number }[] = [];
  private playing = false;
  private pending: { seq: number; move: Move; flying: boolean } | null = null;
  private opened = -1;
  private ended = false;
  private seen = new Map<string, number>();
  private ticker = 0;

  constructor(private readonly link: Link) {
    super();
  }

  /** Takes in the server's latest word on the room. Hearing the same news twice does no harm. */
  sync(room: RoomView, playAt = 0) {
    this.room = room;
    const g = room.game;
    if (!g) return;
    if (g.id !== this.game) return void this.open(room, g);
    const fresh = g.log.slice(this.heard);
    this.heard = g.log.length;
    if (this.pending && this.heard > this.pending.seq) this.pending = null;
    this.queue.push(...fresh.map((entry) => ({ entry, playAt })));
    this.countWins();
    void this.drain();
  }

  leave() {
    this.halt();
    this.room = null;
    this.game = '';
    if (this.snap) this.clear();
  }

  private halt() {
    this.run++;
    window.clearInterval(this.ticker);
    this.quiet();
  }

  private async open(room: RoomView, g: GameView) {
    this.halt();
    const run = this.run;
    this.resetScore();
    Object.assign(this, { game: g.id, heard: g.log.length, queue: [], playing: true, pending: null, opened: -1, ended: false });
    let board: Board = { hands: [[1, 1], [1, 1]], turn: g.opener };
    this.seen = new Map([[positionKey(board), 1]]);
    const history = [];
    const score: [number, number] = [0, 0];
    for (const e of g.log) {
      const { line, award } = tell(board, e.m, room.rules, this.streak, e.auto);
      history.push(line);
      if (award) {
        score[e.p] += award.points;
        this.tally[e.p].set(award.label, (this.tally[e.p].get(award.label) ?? 0) + award.points);
      }
      board = this.after(board, e);
    }
    const names = room.seats.map((s) => s!.card.name) as [string, string];
    const player = (i: Player) => ({ name: names[i], local: i === 0, score: score[i], wins: room.series[i] });
    this.lay({ mode: 'online', rules: room.rules, names, friend: room.friend }, [player(0), player(1)], board, history);
    this.ticker = window.setInterval(() => this.tick(), 100);
    await pause(g.log.length || g.over ? 400 : clamp(g.startedAt + OPENING - this.link.now(), 400, OPENING));
    if (run !== this.run) return;
    this.playing = false;
    void this.drain();
  }

  private after(board: Board, e: LogEntry): Board {
    const next = e.m ? applyMove(board, e.m, this.room!.rules) : passTurn(board);
    const key = positionKey(next);
    this.seen.set(key, (this.seen.get(key) ?? 0) + 1);
    return next;
  }

  private countWins() {
    const { players } = this.snap!;
    const { series } = this.room!;
    if (players.some((p, i) => p.wins !== series[i])) this.update({ players: players.map((p, i) => ({ ...p, wins: series[i] })) as Snapshot['players'] });
  }

  /** Shows waiting turns one after the other. */
  private async drain() {
    if (this.playing) return;
    this.playing = true;
    const run = this.run;
    let jumped = false;
    for (let next = this.queue.shift(); next; next = this.queue.shift()) {
      const { entry, playAt } = next;
      // both screens start at the moment the server named
      const early = Math.min(400, playAt - this.link.now());
      if (early > 8) await pause(early);
      if (run !== this.run) return;
      const board = this.snap!.board;
      // several moves behind, or nobody is looking: go straight to where things stand
      const hurry = document.hidden || this.queue.some((q) => q.entry.m);
      if (entry.m && !hurry) {
        if (!(await this.perform(entry.m, entry.auto))) return;
      } else {
        const { line, award } = tell(board, entry.m, this.room!.rules, this.streak, entry.auto);
        this.log(line);
        if (award) this.award(entry.p, award.label, award.points);
        jumped ||= Boolean(entry.m);
        if (!entry.m && !hurry) {
          this.update({ phase: 'busy', clock: null });
          this.stage?.setTurn(entry.p);
          this.say(`${this.snap!.players[entry.p].name} has no legal move. The turn passes.`);
          await pause(1500);
          if (run !== this.run) return;
        }
      }
      const after = this.after(board, entry);
      this.update({ board: after, shown: after.hands });
    }
    if (jumped) this.stage?.reset(this.snap!.board.hands);
    this.playing = false;
    this.settle();
  }

  /** Nothing left to show: open the turn, or finish. */
  private settle() {
    const g = this.room!.game!;
    const { board } = this.snap!;
    if (JSON.stringify(board) !== JSON.stringify(g.board)) {
      // cannot happen while both sides run the same rules; if it ever does, the server is right
      this.game = '';
      return this.link.refresh();
    }
    if (g.over) return void this.finish(g.over);
    if (this.opened !== this.heard) {
      this.opened = this.heard;
      this.openTurn(board.turn === 0);
      if (this.seen.get(positionKey(board)) === REPEATS - 1) this.say('This position has come up twice. Once more and it is a draw.', 4200);
    }
    this.tick();
    if (this.pending && !this.pending.flying) void this.request();
  }

  private async finish(over: Over) {
    if (this.ended) return;
    this.ended = true;
    const run = this.run;
    const { winner, reason } = over;
    this.quiet();
    this.update({ phase: 'over', clock: null, attacks: [], splits: [], notice: null });
    if (winner !== null) {
      this.award(winner, 'Win', POINTS.win);
      if (this.snap!.board.hands[winner].every(Boolean)) this.award(winner, 'Both hands standing', POINTS.bothHands);
      sound.play(winner === 0 ? 'win' : 'lose');
    }
    sound.setTension(0.1);
    await this.stage?.celebrate(winner);
    if (run !== this.run) return;
    const moves = this.room!.game!.log.filter((e) => e.m).length;
    this.update({ result: { winner, reason, turns: Math.max(1, Math.ceil(moves / 2)), stars: null, record: false, lines: this.lines(0) } });
  }

  /* ---- your move ---- */

  protected commit(move: Move) {
    this.pending = { seq: this.heard, move, flying: false };
    void this.request();
  }

  /** Keeps asking until the server has answered. It ignores repeats, so asking twice is safe. */
  private async request() {
    const p = this.pending!;
    const run = this.run;
    p.flying = true;
    this.update({ phase: 'sending', selected: null, attacks: [], splits: [], notice: null });
    // the hand stays up, so the tap feels answered while the message travels
    this.stage?.setHints({ selectable: [], selected: p.move.kind === 'attack' ? handId(0, p.move.from) : null });
    try {
      await this.link.send('move', { game: this.game, seq: p.seq, move: p.move });
    } catch (e) {
      if (this.pending !== p || run !== this.run) return;
      p.flying = false;
      const { code } = e as { code?: string };
      if (code === 'timeout' || code === 'slow_down') return void pause(700).then(() => this.pending === p && !p.flying && this.request());
      if (code === 'offline') return; // the next sync() after reconnecting sends it again
      this.pending = null;
      this.opened = -1;
      this.link.refresh();
    }
  }

  protected override aimed(side: Side | null) {
    this.link.send('aim', { side }).catch(() => {});
  }

  /** The opponent picks up a hand, or puts it down. */
  showAim(side: Side | null) {
    if (this.snap?.phase !== 'thinking') return;
    this.update({ aim: side });
    this.stage?.setHints({ selectable: [], selected: side === null ? null : handId(1, side) });
  }

  emote(p: Player, symbol: string) {
    this.stage?.emote(p, symbol);
  }

  /** The clock belongs to the server; this only works out what it must be showing. */
  private tick() {
    const s = this.snap;
    const g = this.room?.game;
    if (!s || !g || (s.phase !== 'choose' && s.phase !== 'thinking')) return;
    if (g.deadline === null) return void (s.clock && this.update({ clock: null }));
    const limit = this.room!.turnMs / 1000;
    const left = clamp((g.deadline - this.link.now()) / 1000, 0, limit);
    if (s.phase === 'choose' && left > 0 && left < 5.05 && s.clock && Math.ceil(left) !== Math.ceil(s.clock.left)) sound.play('tick', Math.ceil(left));
    if (!s.clock || Math.abs(s.clock.left - left) > 0.05) this.update({ clock: { limit, left } });
  }
}
