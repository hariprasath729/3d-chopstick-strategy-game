import { useState } from 'react';
import { match } from '../game/Match';
import { VARIANTS } from '../game/rules';
import { settings } from '../game/saved';
import { useStore } from '../lib/store';
import { online } from '../online/online';
import { SKIN_TONES } from '../scene/skin';
import type { Angle, Quality } from '../scene/types';
import { Choice, Modal, Slider, StickButton, Switch } from './controls';
import { HistoryList } from './Game';
import { StickText } from './StickText';
import { useSnapshot } from './table';

/** "4 + 3" and what comes of it, set in sticks. */
function Sum({ a, b, result }: { a: number; b: number; result: string }) {
  return (
    <span className="sum">
      <StickText text={String(a)} hidden />
      <span>+</span>
      <StickText text={String(b)} hidden />
      <span className="sum-result">{result}</span>
      <span className="sr-only">
        {a} plus {b}: {result}
      </span>
    </span>
  );
}

const EXAMPLES: Record<string, string> = { rollover: 'leaves 2', cutoff: 'is out', exact: 'is not allowed' };

export function RulesDialog({ onClose }: { onClose(): void }) {
  return (
    <Modal title="RULES" wide onClose={onClose}>
      <div className="prose">
        <p className="lead">Put both of your opponent’s hands out. A hand is out when it reaches exactly five fingers.</p>

        <h3>On your turn</h3>
        <dl className="terms">
          <dt>Attack</dt>
          <dd>Tap one of their hands with one of yours. Your finger count is added to theirs. Yours stays the same.</dd>
          <dt>Split</dt>
          <dd>Share your fingers between your hands in a new way. The total stays the same, and just swapping the two numbers is not a move. Giving fingers to a hand that is out brings it back.</dd>
        </dl>

        <h3>Past five</h3>
        <p>You choose one of three versions before a match.</p>
        <ul className="variants">
          {VARIANTS.map((v) => (
            <li key={v.id}>
              <strong>{v.name}</strong>
              <span>{v.short}</span>
              <Sum a={4} b={3} result={EXAMPLES[v.id]} />
            </li>
          ))}
        </ul>

        <h3>Draws and stuck hands</h3>
        <p>If the same position comes up three times the match is a draw, so nobody can shuffle fingers forever. If you have no legal move your turn passes, and if neither side can move it is a draw.</p>

        <h3>Online</h3>
        <p>You have 30 seconds a turn. When they run out the server makes a random move for you, and three of those in a row lose the match. If your connection drops you can come straight back, with 90 seconds for that in each match.</p>
        <p>Matches from Play online move your rating. It starts at 1,000, and beating a stronger player is worth more. Friend matches leave it alone.</p>

        <h3>Score</h3>
        <p>10 points for each finger you add, 150 for a knockout and more for knockouts in a row, 50 for bringing a hand back. Winning, keeping both hands and playing fast on the clock all add more.</p>

        <h3>Controls</h3>
        <dl className="keys">
          <dt>Mouse or touch</dt>
          <dd>Pick your hand, then theirs. Or drag yours onto theirs. Drag your hands together to split.</dd>
          <dt>
            <kbd>1</kbd> <kbd>2</kbd>
          </dt>
          <dd>Your left and right hand</dd>
          <dt>
            <kbd>3</kbd> <kbd>4</kbd>
          </dt>
          <dd>Their hands, from the left of the screen</dd>
          <dt>Arrows, <kbd>Enter</kbd></dt>
          <dd>Move between hands and choose</dd>
          <dt>
            <kbd>A</kbd> <kbd>S</kbd>
          </dt>
          <dd>Attack, split</dd>
          <dt>
            <kbd>Esc</kbd> <kbd>P</kbd>
          </dt>
          <dd>Put a hand back down, pause</dd>
          <dt>
            <kbd>R</kbd> <kbd>M</kbd> <kbd>H</kbd>
          </dt>
          <dd>Restart, sound, these rules</dd>
          <dt>
            <kbd>C</kbd>
          </dt>
          <dd>Chat in online matches</dd>
        </dl>
      </div>
    </Modal>
  );
}

const ANGLES: { id: Angle; name: string }[] = [
  { id: 'low', name: 'Low' },
  { id: 'classic', name: 'Classic' },
  { id: 'above', name: 'From above' },
];
const GRAPHICS: { id: Quality; name: string }[] = [
  { id: 'auto', name: 'Auto' },
  { id: 'high', name: 'High' },
  { id: 'medium', name: 'Medium' },
  { id: 'low', name: 'Low' },
];

export function SettingsDialog({ onClose }: { onClose(): void }) {
  const s = useStore(settings);
  const tone = (player: 0 | 1) => (
    <fieldset className="tones">
      <legend className="row-label">{player ? 'Player B’s hands' : 'Player A’s hands'}</legend>
      <div className="tone-row">
        {SKIN_TONES.map((t, i) => (
          <label key={t.skin} className="tone" style={{ background: t.skin }}>
            <input
              type="radio"
              name={`tone-${player}`}
              aria-label={`Skin tone ${i + 1} of ${SKIN_TONES.length}`}
              checked={s.tones[player] === i}
              onChange={() => settings.set({ tones: player ? [s.tones[0], i] : [i, s.tones[1]] })}
            />
          </label>
        ))}
      </div>
    </fieldset>
  );
  return (
    <Modal title="SETTINGS" onClose={onClose}>
      <section className="setting-group">
        <Switch label="Sound effects" checked={s.sfx} onChange={(sfx) => settings.set({ sfx })} />
        <Slider label="Effects volume" value={s.sfxVolume} disabled={!s.sfx} onChange={(sfxVolume) => settings.set({ sfxVolume })} />
        <Switch label="Music" checked={s.music} onChange={(music) => settings.set({ music })} />
        <Slider label="Music volume" value={s.musicVolume} disabled={!s.music} onChange={(musicVolume) => settings.set({ musicVolume })} />
      </section>
      <section className="setting-group">
        <Switch label="Turn the table each turn" hint="In 2 player matches, the player to move always sits closest." checked={s.turnView} onChange={(turnView) => settings.set({ turnView })} />
        <Switch label="Turn clock" hint="Levels 4 and up. Off, you can take as long as you like." checked={s.clock} onChange={(clock) => settings.set({ clock })} />
        <Switch label="Chat" hint="Messages and reactions from online opponents." checked={s.chat} onChange={(chat) => settings.set({ chat })} />
        <Switch label="Camera movement" hint="Zooms, sways and shakes during play." checked={s.motion} onChange={(motion) => settings.set({ motion })} />
      </section>
      <section className="setting-group">
        {tone(0)}
        {tone(1)}
      </section>
      <section className="setting-group">
        <Choice strip legend="Camera angle" options={ANGLES} value={s.angle} onChange={(angle) => settings.set({ angle })} />
      </section>
      <section className="setting-group">
        <Choice strip legend="Graphics" options={GRAPHICS} value={s.quality} onChange={(quality) => settings.set({ quality })} />
        <p className="row-hint">Auto lowers the detail when your device cannot keep up.</p>
      </section>
    </Modal>
  );
}

interface PauseProps {
  /** Name of the online opponent, who does not stop playing while this is open. */
  opponent: string | null;
  onClose(): void;
  onRules(): void;
  onSettings(): void;
  onLeave(): void;
}

export function PauseDialog({ opponent, onClose, onRules, onSettings, onLeave }: PauseProps) {
  const [sure, setSure] = useState(false);
  if (opponent && sure)
    return (
      <Modal title="RESIGN" onClose={() => setSure(false)}>
        <p>{opponent} gets the win.</p>
        <div className="stack mt-5">
          <StickButton wood autoFocus onClick={() => setSure(false)}>
            Keep playing
          </StickButton>
          <StickButton
            onClick={() => {
              onClose();
              void online.resign();
            }}
          >
            Resign
          </StickButton>
        </div>
      </Modal>
    );
  return (
    <Modal key="pause" title={opponent ? 'MENU' : 'PAUSED'} onClose={onClose}>
      {opponent && <p className="mb-5">The match goes on while this is open.</p>}
      <div className="stack">
        <StickButton wood autoFocus onClick={onClose}>
          {opponent ? 'Back to the match' : 'Resume'}
        </StickButton>
        {!opponent && (
          <StickButton
            onClick={() => {
              onClose();
              match.restart();
            }}
          >
            Restart match
          </StickButton>
        )}
        <StickButton onClick={onRules}>Game rules</StickButton>
        <StickButton onClick={onSettings}>Settings</StickButton>
        {opponent ? <StickButton onClick={() => setSure(true)}>Resign</StickButton> : <StickButton onClick={onLeave}>Leave match</StickButton>}
      </div>
    </Modal>
  );
}

export function HistoryDialog({ onClose }: { onClose(): void }) {
  const s = useSnapshot();
  return (
    <Modal title="HISTORY" onClose={onClose}>
      {s && <HistoryList entries={s.history} players={s.players} />}
    </Modal>
  );
}

export function NoServerDialog({ onClose, onComputer, onLocal }: { onClose(): void; onComputer(): void; onLocal(): void }) {
  const [state, setState] = useState<'idle' | 'asking' | 'failed'>('idle');
  return (
    <Modal title="NO SERVER" onClose={onClose}>
      <p>This page can’t reach the game server, and online play needs it. Everything else works.</p>
      <div className="stack mt-6">
        <StickButton wood autoFocus onClick={onComputer}>
          Play with computer
        </StickButton>
        <StickButton onClick={onLocal}>Local multiplayer</StickButton>
        <StickButton
          disabled={state === 'asking'}
          onClick={() => {
            setState('asking');
            void online.check().then((up) => (up ? onClose() : setState('failed')));
          }}
        >
          {state === 'asking' ? 'Asking' : state === 'failed' ? 'Still no answer. Try again' : 'Try again'}
        </StickButton>
      </div>
    </Modal>
  );
}

/** Shown when the same account opens the game somewhere else. */
export function ReplacedDialog() {
  return (
    <Modal title="MOVED" onClose={() => {}}>
      <p>You opened the game in another window or on another device, so this one stepped aside.</p>
      <div className="stack mt-6">
        <StickButton wood autoFocus onClick={() => online.connect()}>
          Play here
        </StickButton>
      </div>
    </Modal>
  );
}
