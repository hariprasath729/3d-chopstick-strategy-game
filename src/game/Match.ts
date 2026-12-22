import { sound } from '../audio/Sound';
import { handId } from '../scene/types';
import { DIFFICULTY, chooseMove, type Difficulty } from './ai';
import { MAX_TURNS, REPEATS, isDeadlock, legalMoves, other, passTurn, positionKey, winnerOf, applyMove, type Board, type EndReason, type Move, type Player } from './rules';
import { recordLevel, settings } from './saved';
import { Table, type LocalConfig, type PlayerState, type Result, type Snapshot } from './Table';
import { POINTS, tell } from './tell';

const WIN_POINTS: Record<Difficulty, number> = { easy: 300, medium: 600, hard: 1000 };

/** Matches on this device: two players, the computer and the levels. Whose turn it is and when it ends is decided here. */
export class Match extends Table {
  private seen = new Map<string, number>();
  private turns = 0;
  private opener: Player = 0;
  private paused = false;
  private wake: (() => void)[] = [];
  private ticker = 0;

  private get config() {
    return this.snap!.config as LocalConfig;
  }

  /* ---- lifecycle ---- */

  start(config: LocalConfig, keep = false) {
    const carry = keep && this.snap ? this.snap.players : null;
    // the opening move matters, so it alternates between matches; levels fix it
    this.opener = config.mode === 'level' ? config.level.first : keep ? other(this.opener) : 0;
    const hands: Board['hands'] = config.mode === 'level' ? config.level.start : [[1, 1], [1, 1]];
    const player = (i: Player): PlayerState => ({
      name: config.names[i],
      local: config.mode === 'duel' || i === 0,
      score: config.mode === 'level' ? 0 : (carry?.[i].score ?? 0),
      wins: carry?.[i].wins ?? 0,
    });
    this.halt();
    this.resetScore();
    this.turns = 0;
    const board: Board = { hands, turn: this.opener };
    this.seen = new Map([[positionKey(board), 1]]);
    this.lay(config, [player(0), player(1)], board);
    void this.open(this.run);
  }

  private async open(run: number) {
    if (await this.wait(this.stage?.plain ? 200 : 1350, run)) this.beginTurn();
  }

  /** Same opponent and rules; the other player opens. */
  rematch() {
    if (this.snap) this.start(this.config, true);
  }

  /** Throws the current game away without touching the score or who opened. */
  restart() {
    if (!this.snap) return;
    this.opener = other(this.opener);
    const { players, result } = this.snap;
    // points earned in an abandoned game do not count
    if (!result && this.config.mode !== 'level') this.snap = { ...this.snap, players: [this.refund(players[0], 0), this.refund(players[1], 1)] };
    this.start(this.config, true);
  }

  private refund(p: PlayerState, i: Player): PlayerState {
    return { ...p, score: p.score - this.lines(i).reduce((n, l) => n + l.points, 0) };
  }

  quit() {
    if (!this.snap) return;
    this.halt();
    this.clear();
  }

  private halt() {
    this.run++;
    this.setPaused(false);
    window.clearInterval(this.ticker);
    this.quiet();
  }

  /** Dialogs pause the clock and hold the computer's next move. */
  setPaused(on: boolean) {
    this.paused = on;
    if (!on) this.wake.splice(0).forEach((f) => f());
  }

  private async wait(ms: number, run: number) {
    await new Promise((r) => window.setTimeout(r, ms));
    while (this.paused && run === this.run) await new Promise<void>((r) => this.wake.push(r));
    return run === this.run;
  }

  /* ---- turns ---- */

  private beginTurn() {
    const s = this.snap;
    if (!s) return;
    const { board, config } = s;
    if (!legalMoves(board, config.rules).length) return void (isDeadlock(board, config.rules) ? this.end(null, 'deadlock') : this.pass());
    const { local } = s.players[board.turn];
    this.openTurn(local);
    if (local) return this.startClock();
    this.update({ notice: null });
    void this.think(this.run);
  }

  private async pass() {
    const run = this.run;
    const { board, players, config } = this.snap!;
    this.log(tell(board, null, config.rules, this.streak).line);
    this.update({ phase: 'busy', clock: null });
    this.stage?.setTurn(board.turn);
    this.stage?.setHints({ selectable: [], selected: null });
    this.say(`${players[board.turn].name} has no legal move. The turn passes.`);
    if (await this.wait(1500, run)) this.advance(passTurn(board));
  }

  private async think(run: number) {
    const { board } = this.snap!;
    const config = this.config;
    const skill = config.mode === 'level' ? config.level.skill : DIFFICULTY[config.mode === 'cpu' ? config.difficulty : 'easy'].skill;
    const move = chooseMove(board, config.rules, skill, this.seen);
    if (!(await this.wait(620 + Math.random() * 480, run)) || !move) return;
    if (move.kind === 'attack') {
      this.stage?.setHints({ selectable: [], selected: handId(board.turn, move.from) });
      if (!(await this.wait(380, run))) return;
    }
    await this.play(move);
  }

  private startClock() {
    const config = this.config;
    window.clearInterval(this.ticker);
    const limit = config.mode === 'level' && settings.get().clock ? config.level.clock : null;
    if (!limit) return this.update({ clock: null });
    this.update({ clock: { limit, left: limit } });
    let last = performance.now();
    this.ticker = window.setInterval(() => {
      const now = performance.now();
      const dt = (now - last) / 1000;
      last = now;
      const c = this.snap?.clock;
      if (this.paused || !c || !this.choosing) return;
      const left = Math.max(0, c.left - Math.min(dt, 0.5));
      if (left > 0 && left < 5.05 && Math.ceil(left) !== Math.ceil(c.left)) sound.play('tick', Math.ceil(left));
      this.update({ clock: { limit, left } });
      if (left === 0) this.timeUp();
    }, 100);
  }

  private timeUp() {
    const { board, config } = this.snap!;
    const moves = legalMoves(board, config.rules);
    void this.play(moves[Math.floor(Math.random() * moves.length)], true);
  }

  protected commit(move: Move) {
    void this.play(move);
  }

  private async play(move: Move, forced = false) {
    const s = this.snap;
    if (!s || (s.phase !== 'choose' && s.phase !== 'thinking')) return;
    const { board, config } = s;
    window.clearInterval(this.ticker);
    const saved = s.clock && !forced ? Math.floor(s.clock.left) : 0;
    this.turns++;
    if (!(await this.perform(move, forced))) return;
    if (saved > 0 && s.players[board.turn].local) this.award(board.turn, 'Seconds saved', saved * POINTS.second);
    this.advance(applyMove(board, move, config.rules));
  }

  private advance(board: Board) {
    this.update({ board, shown: board.hands });
    const winner = winnerOf(board);
    if (winner !== null) return void this.end(winner, 'knockout');
    const key = positionKey(board);
    const n = (this.seen.get(key) ?? 0) + 1;
    this.seen.set(key, n);
    if (n >= REPEATS) return void this.end(null, 'repetition');
    if (this.turns >= MAX_TURNS) return void this.end(null, 'limit');
    this.beginTurn();
    if (n === REPEATS - 1) this.say('This position has come up twice. Once more and it is a draw.', 4200);
  }

  private async end(winner: Player | null, reason: EndReason) {
    const run = this.run;
    const { board } = this.snap!;
    const config = this.config;
    this.update({ phase: 'over', clock: null, attacks: [], splits: [] });
    let stars: Result['stars'] = null;
    let record = false;
    if (winner !== null) {
      const both = board.hands[winner].every(Boolean);
      this.award(winner, 'Win', config.mode === 'level' ? 400 + config.level.id * 100 : config.mode === 'cpu' ? WIN_POINTS[config.difficulty] : POINTS.win);
      if (both) this.award(winner, 'Both hands standing', POINTS.bothHands);
      if (config.mode === 'level' && winner === 0) {
        const own = Math.ceil((this.turns + (this.opener === 0 ? 0 : -1)) / 2);
        const spare = config.level.par - own;
        if (spare > 0) this.award(0, `Won ${spare} ${spare === 1 ? 'turn' : 'turns'} early`, spare * POINTS.underPar);
        stars = [true, both, own <= config.level.par];
        record = recordLevel(config.level.id, this.snap!.players[0].score, stars.filter(Boolean).length);
      }
      const players = [...this.snap!.players] as Snapshot['players'];
      players[winner] = { ...players[winner], wins: players[winner].wins + 1 };
      this.update({ players });
      sound.play(players[winner].local ? 'win' : 'lose');
    }
    sound.setTension(0.1);
    await this.stage?.celebrate(winner);
    if (!(await this.wait(0, run))) return;
    const who: Player = winner ?? 0;
    // against the computer, always report the human's points
    this.update({ result: { winner, reason, turns: Math.ceil(this.turns / 2), stars, record, lines: this.lines(this.snap!.players[who].local ? who : 0) } });
  }
}

export const match = new Match();
