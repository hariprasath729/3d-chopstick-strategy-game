import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { online, useOnline, type Said } from '../../online/online';
import { CHAT_LENGTH, EMOTES, LINES, REPORT_REASONS, isEmote, messageText, type Message, type ReportReason } from '../../online/protocol';
import { Button } from '../controls';

/** The conversation with your opponent: reactions, quick messages and typed ones. */
export function Talk({ onClose }: { onClose(): void }) {
  const o = useOnline();
  const box = useRef<HTMLDivElement>(null);
  const log = useRef<HTMLOListElement>(null);
  const [text, setText] = useState('');
  const [reporting, setReporting] = useState(false);
  const them = o.room?.seats[1]?.card;

  useEffect(() => {
    // on a phone the keyboard would jump up, so only a mouse gets the cursor
    const first = matchMedia('(pointer: coarse)').matches ? 'button' : 'input';
    box.current?.querySelector<HTMLElement>(first)?.focus({ preventScroll: true });
    const away = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node) && !(e.target as Element).closest?.('[data-talk]')) onClose();
    };
    window.addEventListener('pointerdown', away);
    return () => window.removeEventListener('pointerdown', away);
  }, [onClose]);
  useLayoutEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [o.talk]);

  if (!them) return null;
  const muted = o.muted === them.id;
  const quick = (m: Message) => {
    void online.say(m);
    onClose();
  };
  const send = async (e: FormEvent) => {
    e.preventDefault();
    const words = text.trim();
    if (words && (await online.say({ text: words }))) setText('');
  };
  return (
    <div
      ref={box}
      className="talk"
      role="dialog"
      aria-label={`Chat with ${them.name}`}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.stopPropagation();
        onClose();
      }}
    >
      {o.talk.length > 0 && (
        <ol className="talk-log" ref={log}>
          {o.talk.map((s) => (
            <li key={s.id} data-player={s.by}>
              <span className="sr-only">{s.by ? them.name : 'You'}: </span>
              {messageText(s.message)}
            </li>
          ))}
        </ol>
      )}
      <form className="talk-form" onSubmit={(e) => void send(e)}>
        <input value={text} maxLength={CHAT_LENGTH} placeholder="Message" aria-label="Message" autoComplete="off" enterKeyHint="send" onChange={(e) => setText(e.target.value)} />
        <Button type="submit" className="quiet-button" disabled={!text.trim()}>
          Send
        </Button>
      </form>
      <div className="talk-emotes">
        {(Object.keys(EMOTES) as (keyof typeof EMOTES)[]).map((word) => (
          <Button key={word} className="talk-emote" aria-label={word} onClick={() => quick({ word })}>
            {EMOTES[word]}
          </Button>
        ))}
      </div>
      <div className="talk-lines">
        {(Object.keys(LINES) as (keyof typeof LINES)[]).map((word) => (
          <Button key={word} className="talk-line" onClick={() => quick({ word })}>
            {LINES[word]}
          </Button>
        ))}
      </div>
      <div className="talk-foot">
        <button type="button" className="text-button" onClick={() => online.mute(muted ? null : them.id)}>
          {muted ? `Hear ${them.name} again` : `Mute ${them.name}`}
        </button>
        {!o.me?.guest && !them.guest && <button type="button" className="text-button" aria-expanded={reporting} onClick={() => setReporting(!reporting)}>Report</button>}
      </div>
      {reporting && !o.me?.guest && !them.guest && (
        <div className="talk-lines">
          {(Object.keys(REPORT_REASONS) as ReportReason[]).map((r) => (
            <Button
              key={r}
              className="talk-line"
              onClick={() => {
                void online.report(r);
                onClose();
              }}
            >
              {REPORT_REASONS[r]}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}

/** The last thing a player said, next to their name for a few seconds. */
export function Bubble({ said }: { said: Said | null }) {
  const [gone, setGone] = useState(0);
  useEffect(() => {
    if (!said) return;
    // longer messages stay longer
    const t = window.setTimeout(() => setGone(said.id), 3500 + messageText(said.message).length * 45);
    return () => window.clearTimeout(t);
  }, [said]);
  if (!said || gone === said.id) return null;
  return (
    <span key={said.id} className="bubble" data-emote={('word' in said.message && isEmote(said.message.word)) || undefined} role="status">
      {messageText(said.message)}
    </span>
  );
}
