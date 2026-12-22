import { sound } from '../audio/Sound';
import { handId, playerOf, sideOf, type GameStage, type HandId } from '../scene/types';
import type { Difficulty } from './ai';
import type { Level } from './levels';
import { applyMove, legalAttacks, legalSplits, other, total, type Attack, type Board, type EndReason, type Fingers, type Move, type Player, type Rules, type Side, type Split } from './rules';
import { tell, type Line } from './tell';

export type LocalConfig =
  | { mode: 'duel'; rules: Rules; names: [string, string] }
  | { mode: 'cpu'; rules: Rules; names: [string, string]; difficulty: Difficulty }
  | { mode: 'level'; rules: Rules; names: [string, string]; level: Level };
export type MatchConfig = LocalConfig | { mode: 'online'; rules: Rules; names: [string, string]; friend: boolean };

export type HistoryEntry = Line & { id: number };

export interface PlayerState {
  name: string;
  /** Sits at this screen, rather than being the computer or somebody online. */
  local: boolean;
  score: number;
  wins: number;
}

export interface ScoreLine {
  label: string;
  points: number;
}

export interface Result {
  winner: Player | null;
  reason: EndReason;
  turns: number;
  lines: ScoreLine[];
  stars: [boolean, boolean, boolean] | null;
  record: boolean;
}

export interface Snapshot {
  config: MatchConfig;
  players: [PlayerState, PlayerState];
  board: Board;
  /** What the hands show right now. Runs behind `board` while a tap is in the air. */
  shown: readonly [Fingers, Fingers];
  phase: 'opening' | 'choose' | 'sending' | 'thinking' | 'busy' | 'over';
  action: 'attack' | 'split';
  selected: Side | null;
  /** The hand an online opponent is picking up. */
  aim: Side | null;
  attacks: Attack[];
  splits: Split[];
  history: HistoryEntry[];
  notice: { id: number; text: string } | null;
  clock: { limit: number; left: number } | null;
  result: Result | null;
}

/**
 * What every match has in common: picking hands, playing a move out on the table, keeping the
 * history and score. Who referees is up to the subclass: `Match` here, `OnlineMatch` the server.
 * React reads `snapshot`; the stage plays the animations and reports when they land.
 */
export abstract class Table {
  protected snap: Snapshot | null = null;
  protected stage: GameStage | null = null;
  /** Bumped whenever a match starts or ends early, so work left over from the old one is dropped. */
  protected run = 0;
  protected streak: [number, number] = [0, 0];
  protected tally: [Map<string, number>, Map<string, number>] = [new Map(), new Map()];
  private readonly subs = new Set<() => void>();
  private noticeTimer = 0;
  private ids = 0;

  readonly subscribe = (fn: () => void) => {
    this.subs.add(fn);
    return () => void this.subs.delete(fn);
  };
  readonly snapshot = () => this.snap;

  attach(stage: GameStage) {
    this.stage = stage;
  }

  /** A legal move has been chosen. */
  protected abstract commit(move: Move): void;
  /** The player picked up a hand, or put it down. */
  protected aimed(_side: Side | null) {}

  protected update(patch: Partial<Snapshot>) {
    if (!this.snap) return;
    this.snap = { ...this.snap, ...patch };
    this.subs.forEach((f) => f());
  }

  protected clear() {
    this.snap = null;
    this.subs.forEach((f) => f());
    sound.setTension(0);
  }

  protected resetScore() {
    this.streak = [0, 0];
    this.tally = [new Map(), new Map()];
  }

  /** Sets the table for a new match. */
  protected lay(config: MatchConfig, players: [PlayerState, PlayerState], board: Board, history: Line[] = []) {
    this.snap = {
      config, players, board, shown: board.hands, phase: 'opening', action: 'attack', selected: null, aim: null, attacks: [], splits: [],
      history: history.map((line) => ({ ...line, id: ++this.ids })), notice: null, clock: null, result: null,
    };
    this.update({});
    this.stage?.bind({ onPick: (h) => this.pick(h), onDrop: (a, b) => this.drop(a, b) });
    this.stage?.reset(board.hands);
    this.stage?.show('game');
    sound.setTension(0.25);
  }

  /** Opens the turn for whoever is to move; `mine` lets them choose. */
  protected openTurn(mine: boolean) {
    const { board, config } = this.snap!;
    const attacks = legalAttacks(board, config.rules);
    const splits = legalSplits(board.hands[board.turn], config.rules);
    this.update({ phase: mine ? 'choose' : 'thinking', attacks, splits, action: attacks.length ? 'attack' : 'split', selected: null, aim: null });
    this.stage?.setTurn(board.turn);
    this.hint();
    const alive = board.hands.flat().filter(Boolean).length;
    sound.setTension(0.25 + (4 - alive) * 0.3);
  }

  /* ---- choices ---- */

  protected get choosing() {
    return this.snap?.phase === 'choose';
  }

  private select(selected: Side | null, patch: Partial<Snapshot> = {}) {
    this.update({ ...patch, selected });
    this.hint();
    this.aimed(selected);
  }

  /** Clicked, tapped or pressed Enter on a hand. */
  pick(h: HandId) {
    const s = this.snap;
    if (!s || !this.choosing) return;
    const side = sideOf(h);
    const mine = s.board.hands[s.board.turn];
    if (playerOf(h) === s.board.turn) {
      if (s.selected === side && s.action === 'attack') {
        sound.play('click');
        return this.select(null);
      }
      if (!mine[side]) return this.refuse('That hand is out. A split can bring it back.');
      if (!s.attacks.some((a) => a.from === side)) return this.refuse('That hand would push every target past five.');
      sound.play('select');
      return this.select(side, { action: 'attack', notice: null });
    }
    const options = s.attacks.filter((a) => a.to === side && (s.selected === null || a.from === s.selected));
    // with the same count on both hands it does not matter which one taps
    if (options.length === 1 || (options.length && mine[0] === mine[1])) return this.commit(options[0]);
    if (options.length) return this.refuse('Pick one of your own hands first.');
    const target = s.board.hands[other(s.board.turn)][side];
    if (!target) return this.refuse('That hand is already out.');
    this.refuse(s.selected === null ? 'None of your hands can tap that one.' : `${mine[s.selected]} + ${target} goes past five, so that tap is not allowed.`);
  }

  /** Dragged one hand onto another: theirs attacks, your own opens the split. */
  drop(from: HandId, to: HandId) {
    const s = this.snap;
    if (!s || !this.choosing || playerOf(from) !== s.board.turn) return;
    if (playerOf(to) === s.board.turn) return this.setAction('split');
    const move = s.attacks.find((a) => a.from === sideOf(from) && a.to === sideOf(to));
    if (move) return this.commit(move);
    this.select(s.board.hands[s.board.turn][sideOf(from)] ? sideOf(from) : null);
    this.pick(to);
  }

  setAction(action: Snapshot['action']) {
    const s = this.snap;
    if (!s || !this.choosing || s.action === action) return;
    if (action === 'split' && !s.splits.length) return this.refuse(whyNoSplit(s.board.hands[s.board.turn], s.config.rules));
    if (action === 'attack' && !s.attacks.length) return this.refuse('Every tap would go past five. Split instead.');
    sound.play('click');
    this.select(null, { action, notice: null });
  }

  split(move: Split) {
    if (this.choosing) this.commit(move);
  }

  /** Puts a picked hand back down. Returns false when there was nothing to undo. */
  cancel() {
    const s = this.snap;
    if (!s || !this.choosing) return false;
    if (s.action === 'split' && s.attacks.length) this.setAction('attack');
    else if (s.selected !== null) this.select(null);
    else return false;
    return true;
  }

  protected hint() {
    const s = this.snap!;
    const me = s.board.turn;
    if (s.phase !== 'choose' || s.action === 'split') return this.stage?.setHints({ selectable: [], selected: null });
    const own = ([0, 1] as const).filter((side) => s.attacks.some((a) => a.from === side)).map((side) => handId(me, side));
    const theirs = s.selected === null ? [] : s.attacks.filter((a) => a.from === s.selected).map((a) => handId(other(me), a.to));
    this.stage?.setHints({ selectable: [...own, ...theirs], selected: s.selected === null ? null : handId(me, s.selected) });
  }

  protected quiet() {
    window.clearTimeout(this.noticeTimer);
  }

  protected say(text: string, ms = 3200) {
    this.quiet();
    this.update({ notice: { id: ++this.ids, text } });
    this.noticeTimer = window.setTimeout(() => this.update({ notice: null }), ms);
  }

  private refuse(text: string) {
    sound.play('deny');
    this.say(text);
  }

  /* ---- playing a move ---- */

  protected award(p: Player, label: string, points: number, at?: HandId) {
    const t = this.tally[p];
    t.set(label, (t.get(label) ?? 0) + points);
    const players = [...this.snap!.players] as Snapshot['players'];
    players[p] = { ...players[p], score: players[p].score + points };
    this.update({ players });
    if (at !== undefined) this.stage?.float(at, `+${points}`, p);
  }

  protected log(line: Line) {
    this.update({ history: [...this.snap!.history, { ...line, id: ++this.ids }] });
  }

  protected lines(p: Player): ScoreLine[] {
    return [...this.tally[p]].map(([label, points]) => ({ label, points }));
  }

  /** Plays a move out on the table. Resolves false if the match was replaced meanwhile. */
  protected async perform(move: Move, late = false): Promise<boolean> {
    const stage = this.stage;
    if (!this.snap || !stage) return false;
    const run = this.run;
    const { board, config } = this.snap;
    const me = board.turn;
    const next = applyMove(board, move, config.rules);
    const told = tell(board, move, config.rules, this.streak, late);
    this.quiet();
    this.update({ phase: 'busy', selected: null, aim: null, attacks: [], splits: [], clock: null, notice: null });
    stage.setHints({ selectable: [], selected: null });
    const land = () => {
      if (run !== this.run) return;
      this.update({ shown: next.hands });
      this.log(told.line);
      if (told.award) this.award(me, told.award.label, told.award.points, handId(told.award.on, told.award.side));
    };
    if (move.kind === 'attack') {
      const foe = other(me);
      const sum = board.hands[foe][move.to] + board.hands[me][move.from];
      await stage.strike({ from: handId(me, move.from), to: handId(foe, move.to), sum, after: next.hands[foe][move.to] }, land);
    } else await stage.split({ player: me, before: board.hands[me], after: [move.left, move.right] }, land);
    return run === this.run;
  }
}

export function whyNoSplit(hand: Fingers, rules: Rules) {
  const sum = total(hand);
  if (sum === 1) return 'One finger can only change sides, and swapping is not allowed.';
  if (sum >= 7) return `${hand[0]} + ${hand[1]} can only be swapped, and swapping is not allowed.`;
  return rules.sacrifice ? 'There is no other way to share those fingers.' : 'Any split would empty a hand, and this match does not allow that.';
}
