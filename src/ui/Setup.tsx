import { useState } from 'react';
import { DIFFICULTY, type Difficulty } from '../game/ai';
import { LEVELS, type Level } from '../game/levels';
import { VARIANTS, variantName } from '../game/rules';
import { isOpen, nextLevel, progress, setup, totalScore } from '../game/saved';
import type { LocalConfig } from '../game/Table';
import { useStore } from '../lib/store';
import { Button, Choice, StickButton, Switch } from './controls';
import { LockIcon, StarIcon } from './icons';
import { Panel } from './online/parts';
import { StickText } from './StickText';

/** Match set-up on this device: `duel` for two players, `cpu` for a single match or the levels. */
export function Setup({ kind, onBack, onStart }: { kind: 'cpu' | 'duel'; onBack(): void; onStart(c: LocalConfig): void }) {
  const s = useStore(setup);
  const mode = kind === 'duel' ? 'duel' : s.mode === 'level' ? 'level' : 'cpu';
  const [names, setNames] = useState(s.names);
  const clean = (i: 0 | 1) => names[i].trim() || (i ? 'Player B' : 'Player A');

  const start = () => {
    const rules = { variant: s.variant, sacrifice: s.sacrifice };
    setup.set({ names: [clean(0), clean(1)] });
    if (mode === 'duel') onStart({ mode, rules, names: [clean(0), clean(1)] });
    else onStart({ mode: 'cpu', rules, names: [clean(0), 'Computer'], difficulty: s.difficulty });
  };
  const play = (level: Level) => onStart({ mode: 'level', level, rules: level.rules, names: [clean(0), 'Computer'] });

  const nameField = (i: 0 | 1, label: string) => (
    <label className="name-field">
      <span className="row-hint">{label}</span>
      <input
        value={names[i]}
        maxLength={14}
        spellCheck={false}
        autoComplete="off"
        data-player={i}
        onChange={(e) => setNames(i ? [names[0], e.target.value] : [e.target.value, names[1]])}
      />
    </label>
  );

  return (
    <Panel title={kind === 'duel' ? 'LOCAL MATCH' : 'COMPUTER'} label={kind === 'duel' ? 'Local multiplayer' : 'Play with computer'} onBack={onBack}>
      {kind === 'cpu' && (
        <Choice
          strip
          hideLegend
          legend="Against the computer"
          value={mode === 'level' ? 'level' : 'cpu'}
          onChange={(m) => setup.set({ mode: m })}
          options={[
            { id: 'cpu', name: 'Single match' },
            { id: 'level', name: 'Levels' },
          ]}
        />
      )}

      {mode === 'level' ? (
        <LevelList onPlay={play} />
      ) : (
        <form
          className="panel-form"
          onSubmit={(e) => {
            e.preventDefault();
            start();
          }}
        >
          <div className="panel-scroll">
            {mode === 'duel' ? (
              <div className="name-pair">
                {nameField(0, 'First player')}
                {nameField(1, 'Second player')}
              </div>
            ) : (
              <Choice
                legend="Difficulty"
                value={s.difficulty}
                onChange={(difficulty) => setup.set({ difficulty })}
                options={(Object.keys(DIFFICULTY) as Difficulty[]).map((id) => ({ id, name: DIFFICULTY[id].name, note: DIFFICULTY[id].blurb }))}
              />
            )}
            <Choice
              legend="Rules"
              value={s.variant}
              onChange={(variant) => setup.set({ variant })}
              options={VARIANTS.map((v) => ({ id: v.id, name: v.name, note: v.short }))}
            />
            <Switch
              label="A split may empty a hand"
              hint="Moves every finger to one side. Some households ban it."
              checked={s.sacrifice}
              onChange={(sacrifice) => setup.set({ sacrifice })}
            />
          </div>
          <footer className="panel-foot">
            <StickButton wood type="submit">
              Start match
            </StickButton>
          </footer>
        </form>
      )}
    </Panel>
  );
}

function LevelList({ onPlay }: { onPlay(l: Level): void }) {
  const { levels } = useStore(progress);
  const up = nextLevel();
  return (
    <div className="panel-form">
      <p className="level-total">
        Total score <strong>{totalScore(levels).toLocaleString('en')}</strong>
      </p>
      <ol className="level-list">
        {LEVELS.map((l) => {
          const best = levels[l.id];
          const open = isOpen(l.id);
          return (
            <li key={l.id}>
              <Button className="level" disabled={!open} data-next={l.id === up.id || undefined} onClick={() => onPlay(l)}>
                <StickText text={String(l.id)} label={`Level ${l.id}`} className="level-number" />
                <span className="level-text">
                  <span className="level-title">{l.title}</span>
                  <span className="level-note">{open ? l.note : `Beat level ${l.id - 1} to open`}</span>
                </span>
                {open ? (
                  <span className="level-side">
                    <span className="level-rule">{variantName(l.rules.variant)}</span>
                    {best && (
                      <span className="level-best">
                        <span className="stars" role="img" aria-label={`${best.stars} of 3 stars`}>
                          {[1, 2, 3].map((n) => (
                            <StarIcon key={n} on={best.stars >= n} />
                          ))}
                        </span>
                        {best.score.toLocaleString('en')}
                      </span>
                    )}
                  </span>
                ) : (
                  <span className="level-side">
                    <LockIcon />
                  </span>
                )}
              </Button>
            </li>
          );
        })}
      </ol>
      <footer className="panel-foot">
        <StickButton wood onClick={() => onPlay(up)}>
          Play level {up.id}
        </StickButton>
      </footer>
    </div>
  );
}
