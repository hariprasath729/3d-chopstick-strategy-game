import { useState } from 'react';
import type { EndReason } from '../../game/rules';
import type { Result } from '../../game/Table';
import { online, useOnline } from '../../online/online';
import type { RoomView } from '../../online/protocol';
import { StickButton } from '../controls';
import { ScoreTable, possessive, useFirstFocus } from '../Outcome';
import { StickText } from '../StickText';
import { signed } from './Profile';

function reasonText(reason: EndReason, won: boolean, them: string, rounds: number) {
  switch (reason) {
    case 'knockout':
      return `Both of ${won ? possessive(them) : 'your'} hands are out after ${rounds} ${rounds === 1 ? 'round' : 'rounds'}.`;
    case 'resigned':
      return won ? `${them} resigned.` : 'You resigned.';
    case 'abandoned':
      return won ? `${them} lost connection and didn’t make it back.` : 'You were gone for too long.';
    case 'timeout':
      return won ? `${them} let the clock run out three times in a row.` : 'You let the clock run out three times in a row.';
    case 'repetition':
      return 'The same position came up three times.';
    case 'deadlock':
      return 'Nobody can tap or split.';
    case 'limit':
      return 'The match ran past 120 turns.';
  }
}

/** Victory and defeat in an online match, and what to do next. */
export function OnlineOutcome({ room, result, onNext, onMenu }: { room: RoomView; result: Result; onNext(): void; onMenu(): void }) {
  const { link, me } = useOnline();
  const focus = useFirstFocus();
  const [problem, setProblem] = useState('');
  const [you, them] = [room.seats[0], room.seats[1]!];
  const over = room.game!.over!;
  const [mine, theirs] = room.game!.again;
  const { winner } = result;
  const says = winner === null ? 'Draw' : winner === 0 ? 'You win' : 'You lose';
  const here = !them.gone;
  const { name, id } = them.card;
  const known = online.relation(id);

  const guestMatch = Boolean(you.card.guest || them.card.guest);
  const counts = guestMatch
    ? 'Guest matches do not change ratings.'
    : room.friend
    ? 'Friend matches don’t change your rating.'
    : over.ranked === null
      ? ''
      : !over.ranked
        ? 'This one doesn’t change your rating: it was too short, or you two have played enough today.'
        : result.reason === 'abandoned' && winner === 0
          ? 'The win is yours, but a match that was cut short doesn’t raise your rating.'
          : '';

  return (
    <section className="outcome" ref={focus} aria-labelledby="outcome-title" data-player={winner ?? undefined}>
      <h2 id="outcome-title" aria-label={says} role="status">
        <StickText text={says} hidden build className="outcome-short" />
      </h2>
      <p className="outcome-reason">{reasonText(result.reason, winner === 0, name, result.turns)}</p>
      {over.ranked && over.change !== 0 && (
        <p className="outcome-rating">
          Rating <strong className="tnum">{you.card.rating.toLocaleString('en')}</strong> <span className="tnum">{signed(over.change)}</span>
          {winner === 0 && over.streak > 1 && <span className="outcome-streak">{over.streak} wins in a row</span>}
        </p>
      )}
      {counts && <p className="outcome-reason outcome-counts">{counts}</p>}
      <ScoreTable lines={result.lines} caption="Your points" />

      <p className="outcome-offer" role="status">
        {problem || (!here ? `${name} has left.` : theirs && !mine ? `${name} wants a rematch.` : !them.online ? `${name} is reconnecting.` : '')}
      </p>
      <div className="outcome-actions">
        {here && (
          <StickButton wood data-first disabled={mine || link !== 'live'} onClick={() => void online.again()}>
            {mine ? `Waiting for ${name}` : theirs ? 'Accept rematch' : 'Rematch'}
          </StickButton>
        )}
        {room.friend ? (
          room.host === 0 && (
            <StickButton wood={!here} onClick={() => void online.backToLobby()}>
              {here ? 'Change rules' : 'Back to the room'}
            </StickButton>
          )
        ) : (
          <StickButton wood={!here} onClick={onNext}>
            New opponent
          </StickButton>
        )}
        <StickButton onClick={onMenu}>Main menu</StickButton>
      </div>
      {!me?.guest && !them.card.guest && known !== 'friend' && (
        <button type="button" className="text-button outcome-friend" disabled={known === 'asked'} onClick={() => online.askFriend(name).catch((e: Error) => setProblem(e.message))}>
          {known === 'asked' ? 'Friend request sent' : known === 'asks' ? `Accept ${possessive(name)} friend request` : `Add ${name} as a friend`}
        </button>
      )}
    </section>
  );
}
