import { useEffect, useRef } from 'react';
import { LEVELS } from '../game/levels';
import { match } from '../game/Match';
import type { EndReason } from '../game/rules';
import type { LocalConfig, Result, ScoreLine, Snapshot } from '../game/Table';
import { canLetter } from '../lib/glyphs';
import { StickButton } from './controls';
import { StarIcon } from './icons';
import { StickText } from './StickText';

export const possessive = (n: string) => `${n}${n.endsWith('s') ? '’' : '’s'}`;

const REASONS: Partial<Record<EndReason, string>> = {
  repetition: 'The same position came up three times.',
  deadlock: 'Nobody can tap or split.',
  limit: 'The match ran past 120 turns.',
};

/** Puts the keyboard on the main button without scrolling the heading out of view. */
export function useFirstFocus() {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => ref.current?.querySelector<HTMLElement>('[data-first]')?.focus({ preventScroll: true }), []);
  return ref;
}

export function ScoreTable({ lines, caption, record }: { lines: ScoreLine[]; caption: string; record?: boolean }) {
  if (!lines.length) return null;
  return (
    <table className="score-table">
      <caption className="sr-only">{caption}</caption>
      <tbody>
        {lines.map((l) => (
          <tr key={l.label}>
            <th scope="row">{l.label}</th>
            <td>{l.points.toLocaleString('en')}</td>
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr>
          <th scope="row">{record ? 'Score, a new best' : 'Score'}</th>
          <td>{lines.reduce((n, l) => n + l.points, 0).toLocaleString('en')}</td>
        </tr>
      </tfoot>
    </table>
  );
}

/** The end of a match on this device. */
export function Outcome({ s, result, onSetup, onMenu }: { s: Snapshot; result: Result; onSetup(): void; onMenu(): void }) {
  const focus = useFirstFocus();
  const config = s.config as LocalConfig;
  const { players } = s;
  const { winner } = result;
  const alone = config.mode !== 'duel';
  const won = winner === 0;
  const name = winner === null ? '' : players[winner].name;
  const level = config.mode === 'level' ? config.level : null;
  const next = level && won ? LEVELS.find((l) => l.id === level.id + 1) : undefined;
  const says = winner === null ? 'Draw' : alone ? (won ? 'You win' : 'Computer wins') : `${name} wins`;

  return (
    <section className="outcome" ref={focus} aria-labelledby="outcome-title" data-player={winner ?? undefined}>
      <h2 id="outcome-title" aria-label={says} role="status">
        {canLetter(says) ? (
          <StickText text={says} hidden build className={says.length > 10 ? 'outcome-long' : 'outcome-short'} />
        ) : (
          <>
            <span className="outcome-name">{name}</span>
            <StickText text="wins" hidden build className="outcome-short" />
          </>
        )}
      </h2>
      <p className="outcome-reason">
        {winner !== null
          ? `Both of ${alone && winner === 1 ? 'your' : possessive(players[winner ? 0 : 1].name)} hands are out after ${result.turns} ${result.turns === 1 ? 'round' : 'rounds'}.`
          : REASONS[result.reason]}
        {winner === null && level && ' Levels need a win, so play it again.'}
      </p>

      {level && result.stars && (
        <ul className="star-list">
          {[`Beat level ${level.id}`, 'Both hands standing', `Won within ${level.par} of your turns`].map((label, i) => (
            <li key={label} data-on={result.stars![i] || undefined}>
              <StarIcon on={result.stars![i]} />
              {label}
              {!result.stars![i] && <span className="sr-only">, missed</span>}
            </li>
          ))}
        </ul>
      )}

      <ScoreTable lines={result.lines} record={result.record} caption={alone ? 'Your points' : `${players[winner ?? 0].name}’s points`} />

      <div className="outcome-actions">
        {next ? (
          <StickButton wood data-first onClick={() => match.start({ ...config, level: next, rules: next.rules } as LocalConfig)}>
            Level {next.id}: {next.title}
          </StickButton>
        ) : (
          <StickButton wood data-first onClick={() => (level ? match.start(config) : match.rematch())}>
            {level && !won ? 'Try again' : 'Play again'}
          </StickButton>
        )}
        {next && <StickButton onClick={() => match.start(config)}>Replay level {level!.id}</StickButton>}
        <StickButton onClick={onSetup}>{level ? 'All levels' : 'Change match'}</StickButton>
        <StickButton onClick={onMenu}>Main menu</StickButton>
      </div>
    </section>
  );
}
