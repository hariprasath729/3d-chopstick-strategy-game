import { useEffect, useRef, useState, type FormEvent } from 'react';
import { variantName } from '../../game/rules';
import { api } from '../../online/api';
import { online, useOnline } from '../../online/online';
import { levelOf, winRate, type Me, type PastMatch, type Ranking } from '../../online/protocol';
import { Button, Switch } from '../controls';
import { GoogleButton, RecoveryCode } from './Account';
import { AVATARS, Avatar, CountrySelect, Field, Flag, OnlineDot, Panel, copy, countryName } from './parts';

/** Crops to a square in the browser, so a 10 MB photo never has to be uploaded. */
async function shrink(file: File): Promise<Blob> {
  const image = await createImageBitmap(file);
  const side = Math.min(image.width, image.height);
  const c = document.createElement('canvas');
  c.width = c.height = Math.min(384, side);
  c.getContext('2d')!.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, c.width, c.height);
  return new Promise((done, fail) => c.toBlob((b) => (b ? done(b) : fail(new Error('empty'))), 'image/jpeg', 0.9));
}

const RESULT = { win: 'Won', loss: 'Lost', draw: 'Draw' };
const ENDING: Partial<Record<PastMatch['reason'], string>> = { resigned: 'resigned', abandoned: 'left the match', timeout: 'ran out of time' };
const day = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const joined = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
export const signed = (n: number) => (n > 0 ? `+${n}` : n < 0 ? `−${-n}` : '0');

function PastRow({ m }: { m: PastMatch }) {
  const ending = ENDING[m.reason];
  return (
    <li className="past" data-result={m.result}>
      <span className="past-result">{RESULT[m.result]}</span>
      <Avatar of={m.opponent} />
      <span className="past-text">
        <span className="past-name">
          <span>{m.opponent.name}</span> <Flag code={m.opponent.country} /> <OnlineDot on={m.opponent.online} />
        </span>
        <span className="past-more">
          {variantName(m.variant)}, {m.turns} {m.turns === 1 ? 'move' : 'moves'}
          {ending && `, ${m.result === 'win' ? 'they' : 'you'} ${ending}`}
          {m.friend ? ', friend match' : m.ranked ? `, rating ${signed(m.change)}` : ', not ranked'}
        </span>
      </span>
      <time dateTime={m.endedAt}>{day.format(new Date(m.endedAt))}</time>
    </li>
  );
}

type Attempt = (work: () => Promise<unknown>) => Promise<boolean>;

/** A new code for people who lost theirs. Needs the password, so a borrowed phone is not enough. */
function Recovery() {
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [code, setCode] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setError('');
    api<{ recovery: string }>('POST', '/me/recovery', { password }).then(
      (r) => setCode(r.recovery),
      (x: Error) => setError(x.message),
    );
  };
  if (code)
    return (
      <>
        <p className="row-hint">This replaces your old recovery code.</p>
        <RecoveryCode code={code} />
      </>
    );
  if (!open)
    return (
      <Button className="quiet-button" onClick={() => setOpen(true)}>
        New recovery code
      </Button>
    );
  return (
    <form className="inline-form" onSubmit={submit}>
      <Field label="Your password" type="password" autoComplete="current-password" autoFocus value={password} error={error || undefined} onChange={(e) => setPassword(e.target.value)} />
      <Button type="submit" className="quiet-button" disabled={!password}>
        Show code
      </Button>
    </form>
  );
}

function NameForm({ me, onDone }: { me: Me; onDone(): void }) {
  const [name, setName] = useState(me.name);
  const [error, setError] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (name === me.name) return onDone();
    api('PATCH', '/me', { username: name })
      .then(() => online.reload())
      .then(onDone, (x: Error) => setError(x.message));
  };
  return (
    <form className="inline-form" onSubmit={submit}>
      <Field label="Username" value={name} maxLength={16} autoFocus autoComplete="off" autoCapitalize="none" error={error || undefined} onChange={(e) => setName(e.target.value)} />
      <Button type="submit" className="quiet-button">
        Save
      </Button>
    </form>
  );
}

export function Profile({ onBack, onUpgrade }: { onBack(): void; onUpgrade(): void }) {
  const { me, link } = useOnline();
  const [past, setPast] = useState<PastMatch[] | null>(null);
  const [more, setMore] = useState(false);
  const [places, setPlaces] = useState<[number | null, number | null]>([null, null]);
  const [problem, setProblem] = useState('');
  const [copied, setCopied] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const country = me?.country;

  const load = async (before?: string) => {
    const { matches } = await api<{ matches: PastMatch[] }>('GET', `/me/history${before ? `?before=${before}` : ''}`);
    setPast((p) => (before ? [...(p ?? []), ...matches] : matches));
    setMore(matches.length === 20);
  };
  useEffect(() => {
    void online.reload().catch(() => {});
    load().catch((e: Error) => setProblem(e.message));
  }, []);
  useEffect(() => {
    if (!country) return;
    Promise.all(['', `&country=${country}`].map((q) => api<Ranking>('GET', `/leaderboard?period=all${q}`))).then(
      ([world, home]) => setPlaces([world.me?.rank ?? null, home.me?.rank ?? null]),
      () => {},
    );
  }, [country]);

  if (!me) return null;
  const attempt: Attempt = async (work) => {
    setProblem('');
    try {
      await work();
      await online.reload();
      return true;
    } catch (e) {
      setProblem((e as Error).message);
      return false;
    }
  };
  const upload = async (f: File) => {
    let small: Blob;
    try {
      small = await shrink(f);
    } catch {
      return setProblem('That file isn’t a picture this browser can read.');
    }
    await attempt(() => api('PUT', '/me/picture', small));
  };
  const rate = winRate(me.wins, me.losses);
  const stats: [string, string | number][] = [
    ...(!me.guest ? [['Rating', me.rating.toLocaleString('en')] as [string, string]] : []),
    ['Matches', me.wins + me.losses + me.draws],
    ['Wins', me.wins],
    ['Losses', me.losses],
    ['Draws', me.draws],
    ['Win rate', rate === null ? 'None' : `${rate}%`],
  ];

  return (
    <Panel title="PROFILE" label="My profile" wide onBack={onBack}>
      <div className="panel-scroll">
        <section className="me">
          <Avatar of={me} />
          <div className="me-text">
            <h2 className="me-name">{me.name}</h2>
            <p className="who-line">
              <Flag code={me.country} /> {countryName(me.country)} <OnlineDot on={link === 'live'} /> {link === 'live' ? 'Online' : 'Offline'}
            </p>
            <p className="who-line">
              {me.guest ? 'Guest player' : `Level ${levelOf(me)}, joined ${joined.format(new Date(me.since))}`}
            </p>
            <p className="who-line">
              Player ID <strong className="me-id">{me.id}</strong>
              <button
                type="button"
                className="text-button"
                onClick={() =>
                  void copy(me.id).then((done) => {
                    setCopied(done);
                    window.setTimeout(() => setCopied(false), 2000);
                  })
                }
              >
                {copied ? 'Copied' : 'Copy'}
              </button>
            </p>
          </div>
        </section>
        <div className="me-buttons">
          {!me.guest && <input ref={file} type="file" accept="image/*" className="sr-only" tabIndex={-1} aria-hidden="true" onChange={(e) => e.target.files?.[0] && void upload(e.target.files[0])} />}
          {!me.guest && <Button className="quiet-button" onClick={() => file.current?.click()}>Change picture</Button>}
          {me.avatar && (
            <Button className="quiet-button" onClick={() => void attempt(() => api('DELETE', '/me/picture'))}>
              Remove picture
            </Button>
          )}
          {!renaming && (
            <Button className="quiet-button" onClick={() => setRenaming(true)}>
              Change name
            </Button>
          )}
        </div>
        {renaming && <NameForm me={me} onDone={() => setRenaming(false)} />}
        {me.guest && (
          <section className="guest-profile">
            <h2 className="field-title">Default avatar</h2>
            <div className="avatar-picker" role="group" aria-label="Choose a default avatar">
              {AVATARS.map((_, avatar) => (
                <Button
                  key={avatar}
                  className="avatar-choice"
                  aria-label={`Default avatar ${avatar + 1}`}
                  aria-pressed={me.defaultAvatar === avatar}
                  onClick={() => void attempt(() => api('PATCH', '/me', { defaultAvatar: avatar }))}
                >
                  <Avatar of={{ name: me.name, avatar: null, defaultAvatar: avatar }} />
                </Button>
              ))}
            </div>
            <p className="row-hint">Guest match history is temporary until you save your progress.</p>
            <Button className="quiet-button" onClick={onUpgrade}>Create Account / Save My Progress</Button>
          </section>
        )}
        {problem && (
          <p className="form-problem" role="alert">
            {problem}
          </p>
        )}

        <dl className="stats">
          {stats.map(([name, value]) => (
            <div key={name}>
              <dt>{name}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>

        <section>
          <h2 className="field-title">Leaderboard</h2>
          <p>{me.guest ? 'Guest matches do not affect ratings or leaderboard stats.' : places[0] === null ? 'Finish a match from Play online to get a rank.' : `${ordinal(places[0])} in the world${places[1] ? ` and ${ordinal(places[1])} in ${countryName(me.country)}` : ''}, with ${me.ranked.wins} ranked ${me.ranked.wins === 1 ? 'win' : 'wins'}. Best streak ${me.ranked.best}.`}</p>
        </section>

        <section>
          <h2 className="field-title">Match history</h2>
          {past === null ? (
            <p className="row-hint">Loading</p>
          ) : past.length ? (
            <>
              <ol className="pasts">
                {past.map((m) => (
                  <PastRow key={m.id} m={m} />
                ))}
              </ol>
              {more && (
                <Button className="quiet-button" onClick={() => void load(past[past.length - 1].endedAt).catch((e: Error) => setProblem(e.message))}>
                  Older matches
                </Button>
              )}
            </>
          ) : (
            <p>No online matches yet.</p>
          )}
        </section>

        <section className="account-settings">
          <h2 className="field-title">Account</h2>
          {me.email && <p className="row-hint">{me.email}</p>}
          {!me.guest && <div className="field">
            <label htmlFor="home">Country</label>
            <CountrySelect id="home" value={me.country} onChange={(c) => void attempt(() => api('PATCH', '/me', { country: c }))} />
          </div>}
          {!me.guest && <Switch label="Friend requests" hint="Off, only you can add people." checked={me.openRequests} onChange={(openRequests) => void attempt(() => api('PATCH', '/me', { openRequests }))} />}
          {me.hasPassword && <Recovery />}
          {me.hasGoogle ? <p className="row-hint">Google is connected.</p> : <GoogleButton onCredential={(credential) => void attempt(() => api('POST', '/auth/google', { credential }))} />}
          <Button className="quiet-button" onClick={() => void online.logOut().then(onBack)}>
            Log out
          </Button>
        </section>
      </div>
    </Panel>
  );
}

const plural = new Intl.PluralRules('en', { type: 'ordinal' });
const SUFFIX: Record<string, string> = { one: 'st', two: 'nd', few: 'rd', other: 'th' };
const ordinal = (n: number) => `${n.toLocaleString('en')}${SUFFIX[plural.select(n)]}`;
