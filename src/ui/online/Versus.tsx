import { useEffect } from 'react';
import { sound } from '../../audio/Sound';
import { VARIANTS, variantName, type Variant } from '../../game/rules';
import { setup } from '../../game/saved';
import { useStore } from '../../lib/store';
import { online, useOnline } from '../../online/online';
import { levelOf, type PlayerCard, type SeatView } from '../../online/protocol';
import type { GameStage } from '../../scene/types';
import { cn } from '../../utils/cn';
import { StickButton } from '../controls';
import { StickText } from '../StickText';
import { Avatar, Flag, Signal, countryName, secondsTo, useBeat } from './parts';

const clock = (ms: number) => `${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;

function Who({ card, seat, player, className }: { card: PlayerCard; seat: SeatView | null; player: 0 | 1; className: string }) {
  return (
    <section className={cn('who', className)} data-player={player} aria-label={card.name}>
      <Avatar of={card} />
      <div>
        <p className="who-name">{card.name}</p>
        <p className="who-line">
          <Flag code={card.country} /> <span>{countryName(card.country)}</span> {seat && <Signal rtt={seat.rtt} live={seat.online} />}
        </p>
        <p className="who-line">
          Rating {card.rating.toLocaleString('en')}, level {levelOf(card)}
        </p>
        {seat && <p className="who-ready">{!seat.online ? 'Reconnecting' : seat.ready ? 'Ready' : ''}</p>}
      </div>
    </section>
  );
}

/** Looking for an opponent, finding one, and the seconds before the first move. */
export function Versus({ stage, onCancel, onInvite }: { stage: GameStage; onCancel(): void; onInvite(): void }) {
  const o = useOnline();
  const prefs = useStore(setup);
  const { room } = o;
  const them = room?.seats[1] ?? null;
  const found = them !== null;
  useBeat(250);

  useEffect(() => stage.seat(1, found), [stage, found]);
  const starts = room?.startsAt ? secondsTo(room.startsAt) : null;
  useEffect(() => {
    if (starts !== null && starts > 0 && starts <= 3) sound.play('tick', starts);
  }, [starts]);

  if (!o.me) return null;
  const alone = o.link === 'live' && (o.count ?? 0) <= 1;
  const waited = online.searchedFor();

  const toggle = (v: Variant) => {
    const on = prefs.online.includes(v);
    const next = on ? prefs.online.filter((x) => x !== v) : [...prefs.online, v];
    if (!next.length) return;
    sound.play('click');
    setup.set({ online: next });
    online.askForMatch();
  };

  return (
    <main className="versus" data-found={found || undefined}>
      <header className="versus-head">
        <h1>
          <StickText key={String(found)} text={found ? 'MATCH FOUND' : 'SEARCHING'} label={found ? 'Match found' : 'Searching'} build={found} shuffle={!found} className="versus-title" />
        </h1>
        <p aria-live="polite">
          {found
            ? `${room!.friend ? 'Playing' : `You play ${them.card.name} with`} ${variantName(room!.rules.variant)} rules`
            : o.link !== 'live'
              ? 'Connecting to the game server'
              : alone
                ? 'You’re the only one here right now.'
                : `${(o.count ?? 0) - 1} other ${o.count === 2 ? 'player' : 'players'} online`}
        </p>
        {found ? (
          <p className="versus-count tnum" role="timer">
            {starts}
          </p>
        ) : (
          <p className="versus-wait tnum">{clock(waited)}</p>
        )}
      </header>

      <Who card={o.me} seat={room?.seats[0] ?? null} player={0} className="who-you" />
      {them && <Who card={them.card} seat={them} player={1} className="who-them" />}

      <footer className="versus-foot">
        {found ? (
          <>
            {!room!.friend && (
              <StickButton wood disabled={room!.seats[0].ready} onClick={() => void online.ready(true)}>
                {room!.seats[0].ready ? `Waiting for ${them.card.name}` : 'Ready, start now'}
              </StickButton>
            )}
            <StickButton onClick={() => void online.leave()}>Leave</StickButton>
          </>
        ) : (
          <>
            {(alone || waited > 20_000) && (
              <button type="button" className="text-button" onClick={onInvite}>
                Invite a friend instead
              </button>
            )}
            <fieldset className="wants">
              <legend className="row-hint">Rules you’re happy to play</legend>
              {VARIANTS.map((v) => (
                <label key={v.id} className="want">
                  <input type="checkbox" checked={prefs.online.includes(v.id)} disabled={prefs.online.length === 1 && prefs.online[0] === v.id} onChange={() => toggle(v.id)} />
                  <span>{v.name}</span>
                </label>
              ))}
            </fieldset>
            <StickButton onClick={onCancel}>Cancel</StickButton>
          </>
        )}
      </footer>
    </main>
  );
}
