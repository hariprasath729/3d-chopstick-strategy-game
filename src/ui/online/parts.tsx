import { useEffect, useId, useState, type InputHTMLAttributes, type ReactNode } from 'react';
import { COUNTRIES, isCountry } from '../../online/countries';
import { fromServer } from '../../online/api';
import { online } from '../../online/online';
import { cn } from '../../utils/cn';
import { IconButton } from '../controls';
import { BackIcon } from '../icons';
import { StickText } from '../StickText';

/* ---- places ---- */

const names = new Intl.DisplayNames(['en'], { type: 'region' });
export const countryName = (code: string) => names.of(code) ?? code;
const SORTED = COUNTRIES.map((code) => ({ code, name: countryName(code) })).sort((a, b) => a.name.localeCompare(b.name));

/** Best guess from the time zone, then from the language. The player can always change it. */
export function guessCountry() {
  // browsers only know which zones a region has as an optional addition to Intl.Locale
  type Zones = Intl.Locale & { getTimeZones?(): string[]; timeZones?: string[] };
  let spoken = '';
  try {
    spoken = new Intl.Locale(navigator.language || 'en-US').maximize().region ?? '';
  } catch {
    /* an odd language tag: no guess from it */
  }
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const here = COUNTRIES.find((region) => {
    try {
      const place = new Intl.Locale('en', { region }) as Zones;
      return (place.getTimeZones?.() ?? place.timeZones ?? []).includes(zone);
    } catch {
      return false;
    }
  });
  return here ?? (isCountry(spoken) ? spoken : 'US');
}

export function CountrySelect({ value, onChange, everywhere, ...rest }: { value: string; onChange(code: string): void; everywhere?: string; id?: string; 'aria-label'?: string }) {
  return (
    <select className="select" value={value} onChange={(e) => onChange(e.target.value)} {...rest}>
      {everywhere && <option value="">{everywhere}</option>}
      {SORTED.map((c) => (
        <option key={c.code} value={c.code}>
          {c.name}
        </option>
      ))}
    </select>
  );
}

export const Flag = ({ code }: { code: string }) => <img className="flag" src={fromServer(`/flags/${code}.svg`)} alt={countryName(code)} title={countryName(code)} width={21} height={14} />;

/* ---- people ---- */

export function Avatar({ of, className }: { of: { name: string; avatar: string | null; defaultAvatar?: number }; className?: string }) {
  const [broken, setBroken] = useState(false);
  if (of.avatar && !broken) return <img className={cn('avatar', className)} src={fromServer(of.avatar)} alt="" onError={() => setBroken(true)} />;
  if (typeof of.defaultAvatar === 'number' && AVATARS[of.defaultAvatar])
    return (
      <span className={cn('avatar', 'avatar-default', className)} aria-hidden="true">
        {AVATARS[of.defaultAvatar]}
      </span>
    );
  return (
    <span className={cn('avatar', className)} aria-hidden="true">
      <StickText text={/[a-z0-9]/i.exec(of.name)?.[0] ?? 'X'} hidden />
    </span>
  );
}

export const AVATARS = ['🪵', '🦊', '🐼', '🐸', '🐙', '🦉'] as const;

export const OnlineDot = ({ on }: { on: boolean }) => <span className="dot" data-on={on || undefined} role="img" aria-label={on ? 'Online' : 'Offline'} title={on ? 'Online' : 'Offline'} />;

const quality = (rtt: number | null, live: boolean) => (!live ? 0 : rtt === null ? 2 : rtt < 130 ? 3 : rtt < 300 ? 2 : 1);
const QUALITY = ['No connection', 'Slow connection', 'Fair connection', 'Good connection'];

/** Three sticks, one more for each step up in connection quality. */
export function Signal({ rtt, live, numbers }: { rtt: number | null; live: boolean; numbers?: boolean }) {
  const q = quality(rtt, live);
  const label = `${QUALITY[q]}${live && rtt !== null ? `, ${rtt} ms` : ''}`;
  return (
    <span className="signal" data-q={q} title={label}>
      <span role="img" aria-label={label} className="signal-bars">
        {[1, 2, 3].map((n) => (
          <i key={n} data-on={q >= n || undefined} />
        ))}
      </span>
      {numbers && live && rtt !== null && <span className="tnum">{rtt} ms</span>}
    </span>
  );
}

/* ---- building blocks ---- */

/** The side panel every page outside a match lives in. */
export function Panel({ title, label, wide, onBack, children }: { title: string; label: string; wide?: boolean; onBack(): void; children: ReactNode }) {
  const id = useId();
  return (
    <main className={cn('panel', wide && 'panel-wide')} aria-labelledby={id}>
      <header className="panel-head">
        <IconButton label="Back to menu" onClick={onBack}>
          <BackIcon />
        </IconButton>
        <h1 id={id}>
          <StickText text={title} label={label} className="h-7" />
        </h1>
      </header>
      {children}
    </main>
  );
}

export function Field({ label, hint, error, ...input }: { label: string; hint?: string; error?: string } & InputHTMLAttributes<HTMLInputElement>) {
  const id = useId();
  return (
    <div className="field" data-bad={error ? true : undefined}>
      <label htmlFor={id}>{label}</label>
      <input id={id} aria-invalid={Boolean(error)} aria-describedby={error || hint ? `${id}n` : undefined} spellCheck={false} {...input} />
      {(error || hint) && (
        <p id={`${id}n`} className="field-note">
          {error ?? hint}
        </p>
      )}
    </div>
  );
}

/** Re-renders regularly, for anything that counts seconds. */
export function useBeat(ms: number, on = true) {
  const [, beat] = useState(0);
  useEffect(() => {
    if (!on) return;
    const t = window.setInterval(() => beat((n) => n + 1), ms);
    return () => window.clearInterval(t);
  }, [ms, on]);
}

/** Whole seconds until a moment on the server's clock. */
export const secondsTo = (at: number) => Math.max(0, Math.ceil((at - online.now()) / 1000));

/** Copies text, also on pages the browser does not consider secure. */
export async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const box = document.createElement('textarea');
    box.value = text;
    box.style.cssText = 'position:fixed;opacity:0';
    document.body.append(box);
    box.select();
    const done = document.execCommand('copy');
    box.remove();
    return done;
  }
}
