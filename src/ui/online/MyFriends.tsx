import { useEffect, useState, type ReactNode } from 'react';
import { setup } from '../../game/saved';
import { api } from '../../online/api';
import { online, useOnline } from '../../online/online';
import type { PlayerCard } from '../../online/protocol';
import { Button, IconButton } from '../controls';
import { CloseIcon } from '../icons';
import { Avatar, Flag, OnlineDot, countryName } from './parts';

export function Person({ card, isOnline, children }: { card: PlayerCard; isOnline?: boolean; children?: ReactNode }) {
  return (
    <li className="person">
      <Avatar of={card} />
      <div className="person-text">
        <p className="person-name">
          <span>{card.name}</span>
          {isOnline !== undefined && <OnlineDot on={isOnline} />}
        </p>
        <p className="who-line">
          <Flag code={card.country} /> <span className="person-from">{countryName(card.country)}</span> <span className="tnum">{card.rating.toLocaleString('en')}</span>
        </p>
      </div>
      {children}
    </li>
  );
}

/** Sends an invitation, opening a room first if there is none. */
export function InviteButton({ id }: { id: string }) {
  const [state, setState] = useState<'idle' | 'busy' | 'sent'>('idle');
  useEffect(() => {
    if (state !== 'sent') return;
    const t = window.setTimeout(() => setState('idle'), 12_000);
    return () => window.clearTimeout(t);
  }, [state]);
  const send = async () => {
    setState('busy');
    const { variant, sacrifice } = setup.get();
    const ready = online.get().room || (await online.create({ variant, sacrifice }));
    if (ready && (await online.invite(id))) {
      setState('sent');
      online.toast('Invitation sent.');
    } else setState('idle');
  };
  return (
    <Button className="quiet-button" disabled={state !== 'idle'} onClick={() => void send()}>
      {state === 'sent' ? 'Invited' : 'Invite'}
    </Button>
  );
}

/** Who you know: requests, friends and a search for more. */
export function MyFriends() {
  const { friends } = useOnline();
  const [typed, setTyped] = useState('');
  const [found, setFound] = useState<PlayerCard[] | null>(null);
  const [problem, setProblem] = useState('');
  const [leaving, setLeaving] = useState('');
  const name = typed.trim();

  // who is online changes while you look
  useEffect(() => {
    void online.loadFriends();
    const t = window.setInterval(() => !document.hidden && void online.loadFriends(), 20_000);
    return () => window.clearInterval(t);
  }, []);

  useEffect(() => {
    setProblem('');
    setFound(null);
    if (name.length < 2) return;
    let here = true;
    const t = window.setTimeout(() => {
      api<{ players: PlayerCard[] }>('GET', `/players?q=${encodeURIComponent(name)}`).then(
        (r) => here && setFound(r.players),
        (e: Error) => here && setProblem(e.message),
      );
    }, 250);
    return () => {
      here = false;
      window.clearTimeout(t);
    };
  }, [name]);

  const attempt = (work: Promise<unknown>) => {
    setProblem('');
    work.catch((e: Error) => setProblem(e.message));
  };
  const add = (c: PlayerCard) => {
    const known = online.relation(c.id);
    if (known === 'friend') return <span className="person-state">Friend</span>;
    if (known === 'asked') return <span className="person-state">Asked</span>;
    return (
      <Button className="quiet-button" onClick={() => attempt(online.askFriend(c.name))}>
        {known === 'asks' ? 'Accept' : 'Add'}
      </Button>
    );
  };
  const list = friends && [...friends.friends].sort((a, b) => Number(b.online) - Number(a.online));

  return (
    <>
      <div className="field">
        <label htmlFor="find">Find a player</label>
        <input id="find" value={typed} maxLength={16} placeholder="Username" autoComplete="off" autoCapitalize="none" spellCheck={false} onChange={(e) => setTyped(e.target.value)} />
        <p className="field-note" role="status" data-bad={problem ? true : undefined}>
          {problem || (found?.length === 0 ? 'Nobody’s name starts like that.' : '')}
        </p>
      </div>
      {found && found.length > 0 && (
        <ul className="people">
          {found.map((c) => (
            <Person key={c.id} card={c}>
              {add(c)}
            </Person>
          ))}
        </ul>
      )}

      {friends && friends.incoming.length > 0 && (
        <section>
          <h2 className="field-title">Friend requests</h2>
          <ul className="people">
            {friends.incoming.map((c) => (
              <Person key={c.id} card={c}>
                <Button className="quiet-button" onClick={() => attempt(online.acceptFriend(c.id))}>
                  Accept
                </Button>
                <IconButton label={`Decline ${c.name}`} onClick={() => attempt(online.dropFriend(c.id))}>
                  <CloseIcon />
                </IconButton>
              </Person>
            ))}
          </ul>
        </section>
      )}

      <section>
        <h2 className="field-title">Friends</h2>
        {!list ? (
          <p className="row-hint">Loading</p>
        ) : list.length ? (
          <ul className="people">
            {list.map(({ card, online: here }) => (
              <Person key={card.id} card={card} isOnline={here}>
                {leaving === card.id ? (
                  <Button className="quiet-button" onClick={() => attempt(online.dropFriend(card.id))}>
                    Remove
                  </Button>
                ) : (
                  here && <InviteButton id={card.id} />
                )}
                <IconButton label={leaving === card.id ? 'Keep' : `Remove ${card.name}`} onClick={() => setLeaving(leaving === card.id ? '' : card.id)}>
                  <CloseIcon />
                </IconButton>
              </Person>
            ))}
          </ul>
        ) : (
          <p>Nobody yet. Find somebody by name, or add an opponent after a match.</p>
        )}
      </section>

      {friends && friends.outgoing.length > 0 && (
        <section>
          <h2 className="field-title">Waiting for an answer</h2>
          <ul className="people">
            {friends.outgoing.map((c) => (
              <Person key={c.id} card={c}>
                <Button className="quiet-button" onClick={() => attempt(online.dropFriend(c.id))}>
                  Take back
                </Button>
              </Person>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

/** A friend is waiting for you. Shown wherever in the game you are. */
export function InvitationCard() {
  const { invitation, room } = useOnline();
  if (!invitation || room) return null;
  const { from } = invitation;
  return (
    <section className="invitation" role="alert" aria-label={`Invitation from ${from.name}`}>
      <Avatar of={from} />
      <p>
        <strong>{from.name}</strong> wants to play you.
      </p>
      <div className="invitation-buttons">
        <Button className="quiet-button" onClick={() => online.answer(false)}>
          Not now
        </Button>
        <Button className="quiet-button invitation-yes" onClick={() => online.answer(true)}>
          Join
        </Button>
      </div>
    </section>
  );
}
