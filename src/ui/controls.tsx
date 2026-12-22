import { useEffect, useId, useRef, type ButtonHTMLAttributes, type CSSProperties, type ReactNode } from 'react';
import { sound } from '../audio/Sound';
import { cn } from '../utils/cn';
import { CloseIcon } from './icons';
import { StickText } from './StickText';

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { quiet?: boolean };

/** Every button in the game clicks like two sticks knocking. `quiet` leaves the sound to the caller. */
export function Button({ onClick, quiet, type = 'button', ...rest }: ButtonProps) {
  return (
    <button
      type={type}
      onClick={(e) => {
        if (!quiet) {
          sound.unlock();
          sound.play('click');
        }
        onClick?.(e);
      }}
      {...rest}
    />
  );
}

/** A lacquered chopstick: pale wood for the main action, black for the rest. */
export function StickButton({ wood, className, children, ...rest }: ButtonProps & { wood?: boolean }) {
  return (
    <Button className={cn('stick', wood ? 'stick-wood' : 'stick-dark', className)} {...rest}>
      <span className="stick-label">{children}</span>
    </Button>
  );
}

export function IconButton({ label, className, children, ...rest }: ButtonProps & { label: string }) {
  return (
    <Button className={cn('icon-button', className)} aria-label={label} title={label} {...rest}>
      {children}
    </Button>
  );
}

export function Switch({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange(on: boolean): void }) {
  const id = useId();
  return (
    <label className="switch-row">
      <span>
        <span className="row-label">{label}</span>
        {hint && (
          <span className="row-hint" id={id}>
            {hint}
          </span>
        )}
      </span>
      <input
        type="checkbox"
        role="switch"
        className="switch"
        checked={checked}
        aria-describedby={hint ? id : undefined}
        onChange={(e) => {
          sound.unlock();
          onChange(e.target.checked);
          sound.play('click');
        }}
      />
    </label>
  );
}

/** Volume as a chopstick: the bar gets thicker as it gets louder. */
export function Slider({ label, value, disabled, onChange }: { label: string; value: number; disabled?: boolean; onChange(v: number): void }) {
  return (
    <label className="slider-row" data-disabled={disabled || undefined}>
      <span className="row-hint">{label}</span>
      <span className="slider" style={{ '--v': `${value * 100}%` } as CSSProperties}>
        <input
        type="range"
        min={0}
        max={1}
        step={0.05}
        value={value}
        disabled={disabled}
        aria-valuetext={`${Math.round(value * 100)}%`}
        onChange={(e) => onChange(Number(e.target.value))}
        onPointerUp={() => sound.play('click')}
        />
      </span>
    </label>
  );
}

interface Option<T extends string> {
  id: T;
  name: string;
  note?: ReactNode;
}

/** Radio buttons drawn as rows, or as a strip of tabs when there is nothing to explain. */
export function Choice<T extends string>({ legend, hideLegend, options, value, onChange, strip }: { legend: string; hideLegend?: boolean; options: Option<T>[]; value: T; onChange(v: T): void; strip?: boolean }) {
  const name = useId();
  return (
    <fieldset className={strip ? 'strip' : 'choices'}>
      <legend className={hideLegend ? 'sr-only' : 'field-title'}>{legend}</legend>
      {options.map((o) => (
        <label key={o.id} className="choice" data-on={o.id === value || undefined}>
          <input
            type="radio"
            name={name}
            className="choice-input"
            checked={o.id === value}
            onChange={() => {
              sound.unlock();
              sound.play('click');
              onChange(o.id);
            }}
          />
          <span className="choice-name">{o.name}</span>
          {o.note && <span className="choice-note">{o.note}</span>}
        </label>
      ))}
    </fieldset>
  );
}

/** A native modal dialog: focus stays inside and Escape closes it. */
export function Modal({ title, wide, onClose, children }: { title: string; wide?: boolean; onClose(): void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (!d.open) d.showModal();
    return () => d.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className={cn('modal', wide && 'modal-wide')}
      aria-labelledby={id}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onPointerDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="modal-body">
        <header className="modal-head">
          <h2 id={id}>
            <StickText text={title} className="h-7" />
          </h2>
          <IconButton label="Close" onClick={onClose}>
            <CloseIcon />
          </IconButton>
        </header>
        <div className="modal-scroll">{children}</div>
      </div>
    </dialog>
  );
}
