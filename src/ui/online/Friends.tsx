import { useEffect, useRef, useState } from 'react';
import { VARIANTS, variantName, type Rules } from '../../game/rules';
import { setup } from '../../game/saved';
import { useStore } from '../../lib/store';
import { online, useOnline } from '../../online/online';
import { CODE_LENGTH, type RoomView, type SeatView } from '../../online/protocol';
import type { GameStage } from '../../scene/types';
import { Button, Choice, IconButton, StickButton, Switch } from '../controls';
import { CloseIcon } from '../icons';
import { StickText } from '../StickText';
import { InviteButton, MyFriends, Person } from './MyFriends';
import { Avatar, Flag, Panel, Signal, copy, countryName } from './parts';

export function Friends({ stage, invite, onBack }: { stage: GameStage; invite: string | null; onBack(): void }) {
  const { room } = useOnline();
  const guest = Boolean(room?.seats[1]);
  useEffect(() => stage.seat(1, guest), [stage, guest]);
  return room ? <WaitingRoom room={room} onBack={onBack} /> : <Door invite={invite} onBack={onBack} />;
}

function RulesForm({ value, onChange }: { value: Rules; onChange(r: Rules): void }) {
  return (
    <>
      <Choice legend="Rules" value={value.variant} onChange={(variant) => onChange({ ...value, variant })} options={VARIANTS.map((v) => ({ id: v.id, name: v.name, note: v.short }))} />
      <Switch label="A split may empty a hand" hint="Moves every finger to one side. Some households ban it." checked={value.sacrifice} onChange={(sacrifice) => onChange({ ...value, sacrifice })} />
    </>
  );
}

/* ---- making or finding a room ---- */

function Door({ invite, onBack }: { invite: string | null; onBack(): void }) {
  const s = useStore(setup);
  const { friends, me } = useOnline();
  const [chosen, setTab] = useState<'mine' | 'create' | 'join' | null>(invite ? 'join' : null);
  // people with friends start with them, everybody else with a room code
  const tab = chosen ?? (friends && friends.friends.length + friends.incoming.length ? 'mine' : 'create');
  const [code, setCode] = useState(invite ?? '');
  const [busy, setBusy] = useState(false);
  const run = async (work: Promise<unknown>) => {
    setBusy(true);
    await work;
    setBusy(false);
  };
  // an invitation link goes straight in
  const tried = useRef(false);
  useEffect(() => {
    if (!invite || tried.current) return;
    tried.current = true;
    void run(online.join(invite));
  }, [invite]);

  return (
    <Panel title="FRIENDS" label="Play with friends" onBack={onBack}>
      <Choice
        strip
        hideLegend
        legend="Room"
        value={tab}
        onChange={(t) => setTab(t)}
        options={[
          ...(!me?.guest ? [{ id: 'mine' as const, name: 'Friends' }] : []),
          { id: 'create', name: 'Create room' },
          { id: 'join', name: 'Join room' },
        ]}
      />
      {tab === 'mine' ? (
        <div className="panel-form">
          <div className="panel-scroll">
            <MyFriends />
          </div>
        </div>
      ) : (
        <form
          className="panel-form"
          onSubmit={(e) => {
            e.preventDefault();
            void run(tab === 'create' ? online.create({ variant: s.variant, sacrifice: s.sacrifice }) : online.join(code));
          }}
        >
          <div className="panel-scroll">
            {tab === 'create' ? (
              <>
                <p>You get a six-digit code to send to your friend, wherever they are.</p>
                <RulesForm value={s} onChange={({ variant, sacrifice }) => setup.set({ variant, sacrifice })} />
              </>
            ) : (
              <div className="field">
                <label htmlFor="code">Room code</label>
                <input
                  id="code"
                  className="code-input"
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, CODE_LENGTH))}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  placeholder="000000"
                  autoFocus
                />
                <p className="field-note">Six digits, from the friend who made the room</p>
              </div>
            )}
          </div>
          <footer className="panel-foot">
            <StickButton wood type="submit" disabled={busy || (tab === 'join' && code.length !== CODE_LENGTH)}>
              {busy ? 'One moment' : tab === 'create' ? 'Create room' : 'Join room'}
            </StickButton>
          </footer>
        </form>
      )}
    </Panel>
  );
}

/* ---- the waiting room ---- */

function SeatRow({ seat, player, role, onKick }: { seat: SeatView | null; player: 0 | 1; role: string; onKick?(): void }) {
  if (!seat)
    return (
      <li className="seat seat-empty" data-player={player}>
        <span className="avatar" />
        <p>Waiting for your friend</p>
      </li>
    );
  return (
    <li className="seat" data-player={player}>
      <Avatar of={seat.card} />
      <div className="seat-text">
        <p className="seat-name">{seat.card.name}</p>
        <p className="who-line">
          <Flag code={seat.card.country} /> <span className="person-from">{countryName(seat.card.country)}</span> <span className="tnum">{seat.card.rating.toLocaleString('en')}</span>
        </p>
      </div>
      <p className="seat-state" data-ready={seat.ready || undefined}>
        {!seat.online ? 'Reconnecting' : role || (seat.ready ? 'Ready' : 'Not ready')}
        <Signal rtt={seat.rtt} live={seat.online} />
      </p>
      {onKick && (
        <IconButton label={`Remove ${seat.card.name}`} onClick={onKick}>
          <CloseIcon />
        </IconButton>
      )}
    </li>
  );
}

function WaitingRoom({ room, onBack }: { room: RoomView; onBack(): void }) {
  const { friends } = useOnline();
  const [you, friend] = room.seats;
  const hosting = room.host === 0;
  const [copied, setCopied] = useState('');
  const code = room.code!;
  const link = `${location.origin}${location.pathname}?room=${code}`;
  const give = async (what: 'code' | 'link') => {
    if (what === 'link' && navigator.share && matchMedia('(pointer: coarse)').matches) {
      return void navigator.share({ title: '3D Chopsticks', text: `Play Chopsticks with me. Room code: ${code}`, url: link }).catch(() => {});
    }
    setCopied((await copy(what === 'code' ? code : link)) ? what : '');
    window.setTimeout(() => setCopied(''), 2000);
  };
  const set = (rules: Rules) => {
    setup.set(rules);
    void online.setRules(rules);
  };

  return (
    <Panel title="FRIENDS" label="Waiting room" onBack={onBack}>
      <div className="panel-form">
        <div className="panel-scroll">
          <section aria-label="Room code">
            <h2 className="field-title">Room code</h2>
            <StickText key={code} text={code} label={code.split('').join(' ')} build className="room-code" />
            <div className="share">
              <Button className="quiet-button" onClick={() => void give('code')}>
                {copied === 'code' ? 'Copied' : 'Copy code'}
              </Button>
              <Button className="quiet-button" onClick={() => void give('link')}>
                {copied === 'link' ? 'Copied' : 'Share link'}
              </Button>
            </div>
          </section>

          <ul className="seats">
            <SeatRow seat={you} player={0} role={hosting ? 'Host' : ''} />
            <SeatRow seat={friend} player={1} role={!hosting && friend ? 'Host' : ''} onKick={hosting ? () => void online.kick() : undefined} />
          </ul>

          {!friend && friends && friends.friends.some((f) => f.online) && (
            <section>
              <h2 className="field-title">Friends online</h2>
              <ul className="people">
                {friends.friends.filter((f) => f.online).map((f) => (
                  <Person key={f.card.id} card={f.card} isOnline>
                    <InviteButton id={f.card.id} />
                  </Person>
                ))}
              </ul>
            </section>
          )}

          {hosting ? (
            <RulesForm value={room.rules} onChange={set} />
          ) : (
            <section>
              <h2 className="field-title">{variantName(room.rules.variant)} rules</h2>
              <p>
                {VARIANTS.find((v) => v.id === room.rules.variant)!.short} {room.rules.sacrifice ? 'A split may empty a hand.' : 'A split may not empty a hand.'}
              </p>
            </section>
          )}
        </div>
        <footer className="panel-foot">
          {hosting ? (
            <StickButton wood disabled={!friend?.ready || !friend.online} onClick={() => void online.begin()}>
              {!friend ? 'Waiting for a friend' : friend.ready ? 'Start match' : `Waiting for ${friend.card.name}`}
            </StickButton>
          ) : (
            <StickButton wood={!you.ready} onClick={() => void online.ready(!you.ready)}>
              {you.ready ? 'Ready. Waiting for the host' : 'Ready'}
            </StickButton>
          )}
        </footer>
      </div>
    </Panel>
  );
}
