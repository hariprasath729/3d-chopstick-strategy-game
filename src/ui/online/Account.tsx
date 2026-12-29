import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError, api } from '../../online/api';
import { online, useOnline } from '../../online/online';
import type { Me } from '../../online/protocol';
import { Button, Choice, StickButton } from '../controls';
import { CountrySelect, Field, Panel, copy, guessCountry } from './parts';

interface Google {
  accounts: { id: { initialize(o: { client_id: string; callback(r: { credential: string }): void; use_fedcm_for_button?: boolean }): void; renderButton(el: HTMLElement, o: object): void; disableAutoSelect(): void } };
}
declare global {
  interface Window {
    google?: Google;
  }
}

let library: Promise<Google> | null = null;
const loadGoogle = () =>
  (library ??= new Promise((done, fail) => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.async = true;
    s.onload = () => done(window.google!);
    s.onerror = () => {
      library = null;
      fail(new Error('Google did not load'));
    };
    document.head.append(s);
  }));

/** Google draws this button itself. Nothing shows when the server has no Google client ID. */
export function GoogleButton({ onCredential }: { onCredential(credential: string): void }) {
  const { googleClientId } = useOnline();
  const box = useRef<HTMLDivElement>(null);
  const send = useRef(onCredential);
  send.current = onCredential;
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!googleClientId) return;
    let here = true;
    loadGoogle().then(
      (g) => {
        if (!here || !box.current) return;
        g.accounts.id.initialize({ client_id: googleClientId, callback: (r) => send.current(r.credential), use_fedcm_for_button: true });
        g.accounts.id.renderButton(box.current, { theme: 'filled_black', size: 'large', shape: 'rectangular', text: 'continue_with', width: Math.min(400, box.current.clientWidth) });
      },
      () => here && setFailed(true),
    );
    return () => void (here = false);
  }, [googleClientId]);
  if (!googleClientId) return null;
  return failed ? <p className="row-hint">Google sign-in couldn’t load. An ad blocker may be stopping it.</p> : <div ref={box} className="google" />;
}

/** The code that replaces a forgotten password. Shown once, so it comes with a copy button. */
export function RecoveryCode({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="recovery">
      <strong>{code}</strong>
      <Button className="quiet-button" onClick={() => void copy(code).then(setCopied)}>
        {copied ? 'Copied' : 'Copy'}
      </Button>
    </div>
  );
}

type Mode = 'signup' | 'login' | 'recover' | 'google';
type Problem = { field?: string; text: string } | null;
interface Answer {
  user?: Me;
  recovery?: string;
  ticket?: string;
  suggestion?: string;
}
const SEND: Record<Mode, string> = { signup: 'Create account', google: 'Create account', login: 'Log in', recover: 'Set new password' };

export function Account({ why, onBack }: { why: string; onBack(): void }) {
  const { me } = useOnline();
  const [mode, setMode] = useState<Mode>('signup');
  const [ticket, setTicket] = useState('');
  const [form, setForm] = useState({ username: '', email: '', login: '', password: '', code: '' });
  const [country, setCountry] = useState(guessCountry);
  const [problem, setProblem] = useState<Problem>(null);
  const [busy, setBusy] = useState(false);
  /** Logged in, but the recovery code still has to be seen. */
  const [fresh, setFresh] = useState<{ user: Me; recovery: string } | null>(null);

  useEffect(() => {
    if (!me?.guest) return;
    setForm((f) => ({ ...f, username: me.name }));
    setCountry(me.country);
  }, [me?.guest, me?.name, me?.country]);

  const go = (m: Mode) => {
    setMode(m);
    setProblem(null);
  };
  const attempt = async (work: () => Promise<Answer>) => {
    setBusy(true);
    setProblem(null);
    try {
      const r = await work();
      if (r.user && r.recovery) setFresh({ user: r.user, recovery: r.recovery });
      else if (r.user) online.enter(r.user);
      else {
        setTicket(r.ticket!);
        setForm((f) => ({ ...f, username: r.suggestion! }));
        setMode('google');
      }
    } catch (e) {
      setProblem({ field: e instanceof ApiError ? e.field : undefined, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const { username, email, login, password, code } = form;
    const send: Record<Mode, () => Promise<Answer>> = {
      signup: () => api('POST', '/auth/signup', { username, email, password, country }),
      login: () => api('POST', '/auth/login', { login, password }),
      recover: () => api('POST', '/auth/recover', { login, code, password }),
      google: () => api('POST', '/auth/google/finish', { ticket, username, country }),
    };
    void attempt(send[mode]);
  };

  if (fresh)
    return (
      <Panel title="YOUR SEAT" label="Your account" onBack={() => online.enter(fresh.user)}>
        <div className="panel-form">
          <div className="panel-scroll">
            <p>
              {mode === 'recover' ? 'Your password is changed.' : `Welcome, ${fresh.user.name}.`} Keep this code somewhere safe. If you ever forget your password, it’s the only way back in.
            </p>
            <RecoveryCode code={fresh.recovery} />
          </div>
          <footer className="panel-foot">
            <StickButton wood autoFocus onClick={() => online.enter(fresh.user)}>
              Continue
            </StickButton>
          </footer>
        </div>
      </Panel>
    );

  const field = (name: keyof typeof form, label: string, rest: object = {}) => (
    <Field label={label} name={name} value={form[name]} required error={problem?.field === name ? problem.text : undefined} onChange={(e) => setForm({ ...form, [name]: e.target.value })} {...rest} />
  );
  const newcomer = mode === 'signup' || mode === 'google';
  const lead = me?.guest && mode === 'signup'
    ? 'Create an account to save this guest name, match history and stats.'
    : { signup: why, login: why, recover: 'Type the code you got when you signed up, and pick a new password.', google: 'Google knows you. Now pick the name other players will see.' }[mode];

  return (
    <Panel title="YOUR SEAT" label="Your account" onBack={mode === 'recover' ? () => go('login') : onBack}>
      {(mode === 'signup' || mode === 'login') && (
        <Choice
          strip
          hideLegend
          legend="Account"
          value={mode}
          onChange={(m) => go(m)}
          options={[
            { id: 'signup', name: 'Sign up' },
            { id: 'login', name: 'Log in' },
          ]}
        />
      )}
      <form className="panel-form" onSubmit={submit}>
        <div className="panel-scroll">
          <p>{lead}</p>
          {!me && (
            <StickButton
              type="button"
              wood
              className="guest-continue"
              disabled={busy}
              onClick={() => void attempt(() => api('POST', '/auth/guest', { country }))}
            >
              {busy ? 'One moment' : 'Continue as Guest'}
            </StickButton>
          )}
          {(mode === 'signup' || mode === 'login') && <GoogleButton onCredential={(credential) => void attempt(() => api('POST', '/auth/google', { credential }))} />}
          {newcomer && field('username', 'Username', { hint: '3 to 16 letters, numbers or underscores', maxLength: 16, autoComplete: 'username', autoCapitalize: 'none' })}
          {mode === 'signup' && field('email', 'Email', { type: 'email', autoComplete: 'email' })}
          {(mode === 'login' || mode === 'recover') && field('login', 'Username or email', { autoComplete: 'username', autoCapitalize: 'none' })}
          {mode === 'recover' && field('code', 'Recovery code', { autoComplete: 'off', autoCapitalize: 'characters', placeholder: 'XXXX-XXXX-XXXX-XXXX' })}
          {mode !== 'google' && field('password', mode === 'recover' ? 'New password' : 'Password', { type: 'password', autoComplete: mode === 'login' ? 'current-password' : 'new-password', ...(mode === 'login' ? {} : { hint: 'At least 8 characters', minLength: 8 }) })}
          {mode === 'login' && (
            <button type="button" className="text-button justify-self-start" onClick={() => go('recover')}>
              Forgot your password?
            </button>
          )}
          {newcomer && (
            <div className="field">
              <label htmlFor="country">Country</label>
              <CountrySelect id="country" value={country} onChange={setCountry} />
            </div>
          )}
          {problem && !(problem.field && problem.field in form) && (
            <p className="form-problem" role="alert">
              {problem.text}
            </p>
          )}
        </div>
        <footer className="panel-foot">
          <StickButton wood type="submit" disabled={busy}>
            {busy ? 'One moment' : SEND[mode]}
          </StickButton>
        </footer>
      </form>
    </Panel>
  );
}
