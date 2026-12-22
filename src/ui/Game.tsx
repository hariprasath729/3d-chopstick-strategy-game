import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { DIFFICULTY } from '../game/ai';
import { match } from '../game/Match';
import { variantName, type Player } from '../game/rules';
import { settings } from '../game/saved';
import { whyNoSplit, type HistoryEntry, type PlayerState, type Snapshot, type Table } from '../game/Table';
import { useStore } from '../lib/store';
import { online, useOnline, type Said } from '../online/online';
import { levelOf, type RoomView, type SeatView } from '../online/protocol';
import { HANDS, playerOf, sideOf, type GameStage, type HandId } from '../scene/types';
import { cn } from '../utils/cn';
import { Button, IconButton } from './controls';
import { ChatIcon, HistoryIcon, PauseIcon, RestartIcon, SoundIcon } from './icons';
import { OnlineOutcome } from './online/OnlineOutcome';
import { Avatar, Flag, Signal, secondsTo, useBeat } from './online/parts';
import { Bubble, Talk } from './online/Talk';
import { Outcome, possessive } from './Outcome';
import { StickText } from './StickText';
import { useSnapshot, useTable } from './table';

export type GameDialog = 'pause' | 'rules' | 'history';

interface Props {
  stage: GameStage;
  onDialog(d: GameDialog): void;
  onSetup(): void;
  onMenu(): void;
  onNext(): void;
}

/** One person at this screen, so "your turn" says enough. */
const alone = (s: Snapshot) => !s.players.every((p) => p.local);

function matchTitle(s: Snapshot) {
  const { config } = s;
  switch (config.mode) {
    case 'level':
      return `Level ${config.level.id}: ${config.level.title}`;
    case 'cpu':
      return `Computer, ${DIFFICULTY[config.difficulty].name.toLowerCase()}`;
    case 'online':
      return config.friend ? 'Friend match' : 'Online match';
    default:
      return '2 players';
  }
}

export function Game({ stage, onDialog, onSetup, onMenu, onNext }: Props) {
  const table = useTable();
  const s = useSnapshot();
  const o = useOnline();
  const prefs = useStore(settings);
  const byKeyboard = useRef(false);
  const chips = useRef<(HTMLButtonElement | null)[]>([]);
  const [talking, setTalking] = useState(false);
  const net = s?.config.mode === 'online' ? o.room : null;
  const canTalk = net !== null && !net.seats[1]?.gone && prefs.chat;

  const toggleSound = useCallback(() => {
    const p = settings.get();
    const on = !(p.sfx || p.music);
    settings.set({ sfx: on, music: on });
  }, []);
  const toggleTalk = useCallback(() => setTalking((t) => !t), []);
  const stopTalking = useCallback(() => setTalking(false), []);

  useKeyboard({ table, byKeyboard, onDialog, toggleSound, toggleTalk });

  // keyboard players keep a cursor on the table from turn to turn
  const phase = s?.phase;
  const picked = s?.selected ?? null;
  const turn = s?.board.turn;
  useEffect(() => {
    if (phase !== 'choose' || !byKeyboard.current || document.querySelector('dialog[open], .talk')) return;
    const mine = (el: HTMLButtonElement | null) => el && !el.disabled && playerOf(Number(el.dataset.hand) as HandId) === turn;
    const next = picked === null ? chips.current.find(mine) : chips.current.find((el) => el && !el.disabled && !mine(el));
    (document.querySelector<HTMLElement>('.split-option') ?? next)?.focus();
  }, [phase, picked, turn]);

  if (!s) return null;
  const { config, players, board } = s;
  const flipped = config.mode === 'duel' && prefs.turnView && !stage.plain && board.turn === 1 && s.phase !== 'over';
  const near: Player = flipped ? 1 : 0;
  const far: Player = flipped ? 0 : 1;
  const quiet = !(prefs.sfx || prefs.music);
  const plate = (p: Player, className: string) => (
    <Plate p={players[p]} index={p} active={board.turn === p && s.phase !== 'over'} className={className} wins={config.mode !== 'level'} seat={net?.seats[p] ?? null} said={(net && [...o.talk].reverse().find((t) => t.by === p)) || null} />
  );

  return (
    <main className="hud" data-over={s.phase === 'over' || undefined} data-done={s.result ? true : undefined} data-plain={stage.plain || undefined} data-net={net ? true : undefined}>
      <h1 className="sr-only">
        {players[0].name} against {players[1].name}
      </h1>

      {HANDS.map((id) => (
        <Chip key={id} id={id} s={s} stage={stage} table={table} keep={(el) => void (chips.current[id] = el)} />
      ))}

      <div className="match-info">
        <strong>{matchTitle(s)}</strong>
        <span>{variantName(config.rules.variant)} rules</span>
        {net && <Signal rtt={o.rtt} live={o.link === 'live'} numbers />}
      </div>
      <div className="topbar-tools">
        {canTalk && (
          <IconButton label="Chat" data-talk aria-expanded={talking} onClick={toggleTalk}>
            <ChatIcon />
          </IconButton>
        )}
        <IconButton label="Match history" className="only-narrow" onClick={() => onDialog('history')}>
          <HistoryIcon />
        </IconButton>
        <IconButton label={quiet ? 'Turn sound on' : 'Turn sound off'} aria-pressed={!quiet} onClick={toggleSound}>
          <SoundIcon on={!quiet} />
        </IconButton>
        {!net && (
          <IconButton label="Restart match" onClick={() => match.restart()}>
            <RestartIcon />
          </IconButton>
        )}
        <IconButton label={net ? 'Menu' : 'Pause'} onClick={() => onDialog('pause')}>
          <PauseIcon />
        </IconButton>
      </div>
      {talking && canTalk && <Talk onClose={stopTalking} />}

      {plate(far, 'plate-far')}
      {plate(near, 'plate-near')}

      <aside className="history" aria-label="Match history">
        <h2 className="field-title">Match history</h2>
        <HistoryList entries={s.history} players={players} />
      </aside>

      {net && o.link !== 'live' && o.link !== 'replaced' && !s.result && (
        <p className="banner" role="alert">
          Connection lost. Getting you back in
        </p>
      )}

      {s.result && net ? (
        <OnlineOutcome room={net} result={s.result} onNext={onNext} onMenu={onMenu} />
      ) : s.result && config.mode !== 'online' ? (
        <Outcome s={s} result={s.result} onSetup={onSetup} onMenu={onMenu} />
      ) : (
        <Controls s={s} net={net} table={table} />
      )}
    </main>
  );
}

/* ---- on the table ---- */

function Chip({ id, s, stage, table, keep }: { id: HandId; s: Snapshot; stage: GameStage; table: Table; keep(el: HTMLButtonElement | null): void }) {
  const p = playerOf(id);
  const side = sideOf(id);
  const n = s.shown[p][side];
  const mine = p === s.board.turn;
  const can =
    s.phase === 'choose' &&
    s.action === 'attack' &&
    (mine ? s.attacks.some((a) => a.from === side) : s.selected !== null && s.attacks.some((a) => a.from === s.selected && a.to === side));
  const picked = mine && s.selected === side && s.phase === 'choose';
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const el = ref.current;
    stage.anchor(id, el);
    keep(el);
    return () => {
      stage.anchor(id, null);
      keep(null);
    };
    // `keep` only writes to a ref
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, stage]);
  const name = side ? 'Right' : 'Left';
  return (
    <button
      ref={ref}
      type="button"
      className="chip"
      data-hand={id}
      data-player={p}
      data-out={n === 0 || undefined}
      data-picked={picked || undefined}
      disabled={!can}
      aria-pressed={mine ? picked : undefined}
      aria-label={`${s.players[p].name}, ${name.toLowerCase()} hand, ${n === 0 ? 'out' : `${n} ${n === 1 ? 'finger' : 'fingers'}`}`}
      onClick={() => table.pick(id)}
      onFocus={() => stage.setFocus(id)}
      onBlur={() => stage.setFocus(null)}
    >
      <StickText key={n} text={String(n)} hidden build className="chip-count" />
      <span className="chip-side">{n === 0 ? 'Out' : name}</span>
    </button>
  );
}

function Plate({ p, index, active, className, wins, seat, said }: { p: PlayerState; index: Player; active: boolean; className: string; wins: boolean; seat: SeatView | null; said: Said | null }) {
  return (
    <section className={cn('plate', className)} data-player={index} data-active={active || undefined} aria-label={p.name}>
      <span className="plate-stick" aria-hidden="true" />
      {seat && <Avatar of={seat.card} />}
      <div className="plate-text">
        <p className="plate-name">
          <span>{p.name}</span>
        </p>
        <p className="plate-score">
          <span className="tnum">{p.score.toLocaleString('en')}</span>
          <span className="plate-unit">{wins ? `points, ${p.wins} ${p.wins === 1 ? 'win' : 'wins'}` : 'points'}</span>
        </p>
        {seat && (
          <p className="plate-rating">
            <Flag code={seat.card.country} />
            <span>
              <span className="plate-word">Rating </span>
              {seat.card.rating.toLocaleString('en')}
              <span className="plate-word">, level {levelOf(seat.card)}</span>
            </span>
            {index === 1 && <Signal rtt={seat.rtt} live={seat.online} />}
          </p>
        )}
      </div>
      <Bubble said={said} />
    </section>
  );
}

export function HistoryList({ entries, players }: { entries: HistoryEntry[]; players: readonly PlayerState[] }) {
  if (!entries.length) return <p className="history-empty">Moves appear here as you play.</p>;
  return (
    <ol className="history-list" reversed>
      {[...entries].reverse().map((e) => (
        <li key={e.id} data-player={e.player} data-mark={e.mark ?? undefined}>
          <span className="sr-only">{players[e.player].name}: </span>
          <span className="history-title">{e.title}</span>
          <span className="history-detail">{e.detail}</span>
        </li>
      ))}
    </ol>
  );
}

/* ---- the active player's controls ---- */

function prompt(s: Snapshot, net: RoomView | null): { title: string; text: string; late?: boolean } {
  const { board, players, config, phase, action, selected } = s;
  const me = players[board.turn];
  const you = alone(s) && me.local;
  const title = you ? 'Your turn' : `${possessive(me.name)} turn`;
  const last = s.history[s.history.length - 1];
  if (phase === 'opening') {
    const text = config.mode === 'level' ? config.level.note : net ? `${net.turnMs / 1000} seconds a turn.` : 'Every hand starts with one finger.';
    return { title: `${you ? 'You go' : `${me.name} goes`} first`, text };
  }
  if (phase === 'over') return { title: 'Match over', text: last?.detail ?? '' };
  if (phase === 'busy') return { title, text: '' };
  // only worth mentioning when it takes a while
  if (phase === 'sending') return { title, text: 'Sending your move', late: true };
  if (phase === 'thinking') {
    const away = net?.seats[1]?.backBy;
    if (away) return { title: `${me.name} lost connection`, text: `${secondsTo(away)} seconds to come back, or you win` };
    if (!net) return { title, text: 'Choosing a move' };
    return { title, text: s.aim === null ? `${me.name} is thinking` : `${me.name} picks up the ${s.aim ? 'right' : 'left'} hand` };
  }
  if (action === 'split') return { title, text: `Share your ${board.hands[board.turn][0] + board.hands[board.turn][1]} fingers again` };
  return { title, text: selected === null ? 'Pick the hand you want to tap with' : 'Now pick the hand to tap' };
}

function Controls({ s, net, table }: { s: Snapshot; net: RoomView | null; table: Table }) {
  useBeat(500, Boolean(net?.seats[1]?.backBy));
  const { title, text, late } = prompt(s, net);
  const { board, config } = s;
  const mine = s.phase === 'choose';
  return (
    <section className="controls" data-player={board.turn} aria-label="Your move">
      <div className="prompt" aria-live="polite">
        <p className="prompt-title">{title}</p>
        <p className="prompt-text" key={s.notice?.id ?? text} data-late={(late && !s.notice) || undefined}>
          {s.notice?.text ?? text}
        </p>
      </div>
      {s.clock && (
        <div className="clock" data-low={s.clock.left < 5 || undefined} role="timer" aria-label={`${Math.ceil(s.clock.left)} seconds left`}>
          <span className="clock-track">
            <span className="clock-fill" style={{ '--left': s.clock.left / s.clock.limit } as CSSProperties} />
          </span>
          <span className="tnum">{Math.ceil(s.clock.left)}</span>
        </div>
      )}
      <div className="actions">
        <Button quiet className="action" aria-pressed={mine && s.action === 'attack'} aria-disabled={!mine || !s.attacks.length} onClick={() => mine && table.setAction('attack')}>
          <span>Attack</span>
          <kbd>A</kbd>
        </Button>
        <Button
          quiet
          className="action"
          aria-pressed={mine && s.action === 'split'}
          aria-disabled={!mine || !s.splits.length}
          title={mine && !s.splits.length ? whyNoSplit(board.hands[board.turn], config.rules) : undefined}
          onClick={() => mine && table.setAction('split')}
        >
          <span>Split</span>
          <kbd>S</kbd>
        </Button>
      </div>
      {mine && s.action === 'split' && (
        <div className="split-options" role="group" aria-label="New finger counts, left then right">
          {s.splits.map((o) => (
            <Button quiet key={`${o.left}${o.right}`} className="split-option" aria-label={`Left ${o.left}, right ${o.right}`} onClick={() => table.split(o)}>
              <StickText text={String(o.left)} hidden className="h-9" />
              <span aria-hidden="true" className="split-bar" />
              <StickText text={String(o.right)} hidden className="h-9" />
            </Button>
          ))}
        </div>
      )}
    </section>
  );
}

/* ---- keyboard ---- */

interface Keys {
  table: Table;
  byKeyboard: { current: boolean };
  onDialog(d: GameDialog): void;
  toggleSound(): void;
  toggleTalk(): void;
}

function useKeyboard({ table, byKeyboard, onDialog, toggleSound, toggleTalk }: Keys) {
  useEffect(() => {
    const onPointer = () => (byKeyboard.current = false);
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || document.querySelector('dialog[open]')) return;
      if ((e.target as Element).closest?.('.talk')) return;
      byKeyboard.current = true;
      const s = table.snapshot();
      if (!s) return;
      const net = s.config.mode === 'online';
      const arrows: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
      if (arrows[e.key]) {
        if (moveFocus(arrows[e.key])) e.preventDefault();
        return;
      }
      if (e.repeat) return;
      switch (e.key.toLowerCase()) {
        case 'a':
          return table.setAction('attack');
        case 's':
          return table.setAction('split');
        case 'r':
          return net ? undefined : match.restart();
        case 'c':
          if (net && settings.get().chat && !online.get().room?.seats[1]?.gone) {
            e.preventDefault(); // or the letter would end up in the message
            toggleTalk();
          }
          return;
        case 'm':
          return toggleSound();
        case 'p':
          return onDialog('pause');
        case 'h':
        case '?':
          return onDialog('rules');
        case 'escape':
          if (!table.cancel()) onDialog('pause');
          return;
        case '1':
        case '2':
        case '3':
        case '4': {
          // 1 and 2 are your hands, 3 and 4 are theirs, both counted from the left of the screen
          const n = Number(e.key) - 1;
          const own = n < 2;
          const row = [...document.querySelectorAll<HTMLElement>('.chip')]
            .filter((c) => (Number(c.dataset.player) === s.board.turn) === own)
            .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
          const chip = row[n % 2];
          if (chip) table.pick(Number(chip.dataset.hand) as HandId);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onPointer);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onPointer);
    };
  }, [table, byKeyboard, onDialog, toggleSound, toggleTalk]);
}

/** Moves focus to the nearest usable hand, split or button in the direction of an arrow key. */
function moveFocus([dx, dy]: [number, number]) {
  const all = [...document.querySelectorAll<HTMLElement>('.chip:not(:disabled), .split-option, .outcome .stick')];
  if (!all.length) return false;
  const now = document.activeElement as HTMLElement | null;
  if (!now || !all.includes(now)) {
    all[0].focus();
    return true;
  }
  const mid = (el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    return [r.left + r.width / 2, r.top + r.height / 2];
  };
  const [x, y] = mid(now);
  let best: HTMLElement | null = null;
  let score = Infinity;
  for (const el of all) {
    if (el === now) continue;
    const [ex, ey] = mid(el);
    const along = (ex - x) * dx + (ey - y) * dy;
    if (along < 8) continue;
    const across = Math.abs((ex - x) * dy + (ey - y) * dx);
    if (along + across * 2 < score) {
      score = along + across * 2;
      best = el;
    }
  }
  best?.focus();
  return true;
}
