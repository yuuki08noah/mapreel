// Shared UI primitives. OWNER: panels agent (may restyle/extend; must keep these exported names and props compatible).
import type { ReactNode, ButtonHTMLAttributes } from 'react';
import './ui.css';

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'ghost' | 'danger'; size?: 'sm' | 'md'; loading?: boolean };
export function Button({ variant = 'secondary', size = 'md', loading, className = '', children, disabled, ...rest }: ButtonProps) {
  return (
    <button className={`ui-btn ui-btn--${variant} ui-btn--${size} ${className}`} disabled={disabled || loading} data-state={loading ? 'loading' : undefined} {...rest}>
      {children}
    </button>
  );
}

export function IconButton({ label, icon, className = '', ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; icon: IconName }) {
  return (
    <button className={`ui-icon-btn ${className}`} aria-label={label} title={label} {...rest}>
      <Icon name={icon} />
    </button>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="ui-field">
      <span className="ui-field__label">{label}</span>
      {children}
      {hint ? <span className="ui-field__hint">{hint}</span> : null}
    </label>
  );
}

export function Section({ title, children, actions }: { title: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <section className="ui-section">
      <header className="ui-section__head"><h3>{title}</h3>{actions}</header>
      {children}
    </section>
  );
}

export function Slider({ value, min, max, step = 1, onChange, format, label }: { value: number; min: number; max: number; step?: number; onChange: (v: number) => void; format?: (v: number) => string; label: string }) {
  return (
    <div className="ui-slider">
      <input type="range" aria-label={label} min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.currentTarget.value))} />
      <output>{format ? format(value) : value}</output>
    </div>
  );
}

export function Segmented<T extends string | number>({ value, options, onChange, label }: { value: T; options: { value: T; label: ReactNode }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="ui-seg" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={String(o.value)} role="radio" aria-checked={o.value === value} className="ui-seg__opt" onClick={() => onChange(o.value)} type="button">
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Select<T extends string>({ value, options, onChange, label }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; label: string }) {
  return (
    <select className="ui-select" aria-label={label} value={value} onChange={(e) => onChange(e.currentTarget.value as T)}>
      {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  );
}

export function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <label className="ui-toggle">
      <input type="checkbox" role="switch" checked={checked} onChange={(e) => onChange(e.currentTarget.checked)} />
      <span>{label}</span>
    </label>
  );
}

export function ColorInput({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  return <input className="ui-color" type="color" aria-label={label} value={value} onChange={(e) => onChange(e.currentTarget.value)} />;
}

export function TextInput({ value, onChange, placeholder, label }: { value: string; onChange: (v: string) => void; placeholder?: string; label: string }) {
  return <input className="ui-input" aria-label={label} value={value} placeholder={placeholder} onChange={(e) => onChange(e.currentTarget.value)} />;
}

export type IconName =
  | 'play' | 'pause' | 'stop' | 'plus' | 'close' | 'trash' | 'drag' | 'undo' | 'redo' | 'back' | 'search' | 'photo' | 'file' | 'link'
  | 'plane' | 'car' | 'bike' | 'walk' | 'train' | 'boat' | 'line' | 'download' | 'settings' | 'pin' | 'archive' | 'check' | 'warning' | 'chevron';

const PATHS: Record<IconName, string> = {
  play: 'M7 5v14l12-7z', pause: 'M7 5h4v14H7zM13 5h4v14h-4z', stop: 'M6 6h12v12H6z', plus: 'M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6z',
  close: 'M6.4 5 12 10.6 17.6 5 19 6.4 13.4 12l5.6 5.6-1.4 1.4-5.6-5.6L6.4 19 5 17.6l5.6-5.6L5 6.4z', trash: 'M9 3h6l1 2h4v2H4V5h4zM6 9h12l-1 12H7z',
  drag: 'M9 5h2v2H9zM13 5h2v2h-2zM9 11h2v2H9zM13 11h2v2h-2zM9 17h2v2H9zM13 17h2v2h-2z', undo: 'M8 7V3L2 9l6 6v-4h6a4 4 0 0 1 0 8h-3v2h3a6 6 0 0 0 0-12z',
  redo: 'M16 7V3l6 6-6 6v-4h-6a4 4 0 0 0 0 8h3v2h-3a6 6 0 0 1 0-12z', back: 'M15 5 8 12l7 7 1.4-1.4L10.8 12l5.6-5.6z',
  search: 'M10 3a7 7 0 0 1 5.6 11.2l5 5-1.4 1.4-5-5A7 7 0 1 1 10 3zm0 2a5 5 0 1 0 0 10 5 5 0 0 0 0-10z', photo: 'M4 5h16v14H4zm2 2v8l4-4 3 3 2-2 3 3V7z',
  file: 'M6 2h8l5 5v15H6zm7 1v5h5', link: 'M10 14a4 4 0 0 1 0-5.7l3-3a4 4 0 0 1 5.7 5.7l-1.5 1.5-1.4-1.4 1.5-1.5a2 2 0 0 0-2.9-2.9l-3 3a2 2 0 0 0 0 2.9zM14 10a4 4 0 0 1 0 5.7l-3 3a4 4 0 0 1-5.7-5.7l1.5-1.5 1.4 1.4-1.5 1.5a2 2 0 0 0 2.9 2.9l3-3a2 2 0 0 0 0-2.9z',
  plane: 'M21 16v-2l-8-5V3.5a1.5 1.5 0 0 0-3 0V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5z',
  car: 'M5 11l1.5-4.5A2 2 0 0 1 8.4 5h7.2a2 2 0 0 1 1.9 1.5L19 11v7h-2v-2H7v2H5zm2.5-1h9l-1-3h-7zM7 14a1 1 0 1 0 0-2 1 1 0 0 0 0 2zm10 0a1 1 0 1 0 0-2 1 1 0 0 0 0 2z',
  bike: 'M5 13a4 4 0 1 1 0 8 4 4 0 0 1 0-8zm14 0a4 4 0 1 1 0 8 4 4 0 0 1 0-8zM12 6h3l3 7h-2l-1-2.4L12 15h-2l3-5-1-2H12z',
  walk: 'M13 4a2 2 0 1 1 0 .1zM10 8l3-1 3 5h3v2h-4l-1.5-2.5-1 3.5 3 3V22h-2v-3l-3-3-1 6H7l2-11-2 1v3H5V9z',
  train: 'M6 3h12a2 2 0 0 1 2 2v11a3 3 0 0 1-3 3l2 2v1h-2l-3-3h-4l-3 3H5v-1l2-2a3 3 0 0 1-3-3V5a2 2 0 0 1 2-2zm0 3v5h12V6zm2 8a1 1 0 1 0 0 2 1 1 0 0 0 0-2zm8 0a1 1 0 1 0 0 2 1 1 0 0 0 0-2z',
  boat: 'M12 2l1 1v7l6 2-2 6H7l-2-6 6-2V3zM3 20c2 1 4 1 6 0 2 1 4 1 6 0 2 1 4 1 6 0v2c-2 1-4 1-6 0-2 1-4 1-6 0-2 1-4 1-6 0z',
  line: 'M4 18 18 4l2 2L6 20z', download: 'M11 3h2v10l4-4 1.4 1.4L12 16.8 5.6 10.4 7 9l4 4zM5 19h14v2H5z',
  settings: 'M12 8a4 4 0 1 1 0 8 4 4 0 0 1 0-8zm-1-6h2l.5 3 2 .8 2.5-1.8 1.4 1.4-1.8 2.5.8 2 3 .5v2l-3 .5-.8 2 1.8 2.5-1.4 1.4-2.5-1.8-2 .8-.5 3h-2l-.5-3-2-.8-2.5 1.8-1.4-1.4 1.8-2.5-.8-2-3-.5v-2l3-.5.8-2L4.8 5.4l1.4-1.4 2.5 1.8 2-.8z',
  pin: 'M12 2a7 7 0 0 1 7 7c0 5-7 13-7 13S5 14 5 9a7 7 0 0 1 7-7zm0 4a3 3 0 1 0 0 6 3 3 0 0 0 0-6z', archive: 'M3 4h18v4H3zm1 5h16v11H4zm5 3v2h6v-2z',
  check: 'M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z', warning: 'M12 2 1 21h22zm-1 7h2v6h-2zm0 8h2v2h-2z', chevron: 'M8.6 7.4 10 6l6 6-6 6-1.4-1.4L13.2 12z',
};

export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return (
    <svg className="ui-icon" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d={PATHS[name]} fill="currentColor" />
    </svg>
  );
}
