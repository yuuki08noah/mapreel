// Shared UI primitives. OWNER: panels agent (may restyle/extend; must keep these exported names and props compatible).
// Every control is 32px tall (`size="sm"`: 24px), sized for 13px panel text, and styled only through src/styles/tokens.css.
import { createContext, useContext, useId, useState } from 'react';
import type { ButtonHTMLAttributes, CSSProperties, InputHTMLAttributes, KeyboardEvent, ReactNode, Ref } from 'react';
import { LANGUAGES, setLanguage, useLanguage, useMessages, type Language } from '../../i18n';
import './ui.css';
import { Icon, type IconName } from './icons';
import { LANGUAGE_SHORT_LABELS, uiMessages } from './messages';
import { Tooltip, type Placement } from './overlays';

export { Icon, type IconName } from './icons';
export { Dialog, Menu, Popover, Tooltip } from './overlays';
export type { DialogProps, MenuEntry, MenuItem, MenuProps, Placement, PopoverProps, PopoverTriggerProps, TooltipProps } from './overlays';

/* ---------------------------------------------------------------- Buttons */

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  size?: 'sm' | 'md';
  /** Shows a spinner over the label and blocks clicks; the button keeps its width. */
  loading?: boolean;
  /** Leading icon. */
  icon?: IconName;
  /** Stretch to the container width. */
  block?: boolean;
  ref?: Ref<HTMLButtonElement>;
};

export function Button({ variant = 'secondary', size = 'md', loading = false, icon, block = false, className = '', children, disabled, type = 'button', ...rest }: ButtonProps) {
  return (
    <button
      type={type}
      className={`ui-btn ui-btn--${variant} ui-btn--${size}${block ? ' ui-btn--block' : ''} ${className}`}
      disabled={disabled || loading}
      data-state={loading ? 'loading' : undefined}
      aria-busy={loading || undefined}
      {...rest}
    >
      {loading ? <Spinner /> : null}
      <span className="ui-btn__content">
        {icon ? <Icon name={icon} size={16} /> : null}
        {children}
      </span>
    </button>
  );
}

export type IconButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  /** Accessible name; also shown as the tooltip. */
  label: string;
  icon: IconName;
  size?: 'sm' | 'md';
  /** Toggle-button state (sets aria-pressed). Leave undefined for plain actions. */
  pressed?: boolean;
  /** Tooltip side, or null for no tooltip. */
  tooltip?: Placement | null;
  ref?: Ref<HTMLButtonElement>;
};

export function IconButton({ label, icon, size = 'md', pressed, tooltip = 'top', className = '', type = 'button', ...rest }: IconButtonProps) {
  return (
    <Tooltip content={label} placement={tooltip ?? 'top'} disabled={tooltip === null}>
      <button type={type} className={`ui-icon-btn ui-icon-btn--${size} ${className}`} aria-label={label} aria-pressed={pressed} {...rest}>
        <Icon name={icon} size={size === 'sm' ? 14 : 16} />
      </button>
    </Tooltip>
  );
}

/* ---------------------------------------------------------------- Layout */

const FieldControlIdContext = createContext<string | undefined>(undefined);

export interface FieldProps {
  label: string;
  /** Helper line under the control. */
  hint?: ReactNode;
  /** Replaces the hint and marks the field invalid. */
  error?: ReactNode;
  /** `stack`: label above the control. `row`: fixed label column on the left, control fills the rest. */
  layout?: 'stack' | 'row';
  /** One control. TextInput, NumberInput, Select and Slider pick up the label association automatically. */
  children: ReactNode;
}

export function Field({ label, hint, error, layout = 'stack', children }: FieldProps) {
  const controlId = useId();
  return (
    <div className={`ui-field ui-field--${layout}`}>
      <label className="ui-field__label" htmlFor={controlId}>{label}</label>
      <div className="ui-field__control">
        <FieldControlIdContext value={controlId}>{children}</FieldControlIdContext>
      </div>
      {error ? (
        <span className="ui-field__hint ui-field__hint--error" role="alert">
          <Icon name="warning" size={12} />
          {error}
        </span>
      ) : hint ? (
        <span className="ui-field__hint">{hint}</span>
      ) : null}
    </div>
  );
}

export function Section({ title, children, actions }: { title: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <section className="ui-section">
      <header className="ui-section__head">
        <h3>{title}</h3>
        {actions}
      </header>
      {children}
    </section>
  );
}

/* ---------------------------------------------------------------- Range and choice controls */

export interface SliderProps {
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (v: number) => void;
  /** Formats the readout and the value announced to assistive tech. */
  format?: (v: number) => string;
  label: string;
  disabled?: boolean;
  /** Hide the readout on the right. */
  hideValue?: boolean;
  /** Neutral track fill: the shown value is a default or automatic one, not something the user set. */
  muted?: boolean;
}

export function Slider({ value, min, max, step = 1, onChange, format, label, disabled = false, hideValue = false, muted = false }: SliderProps) {
  const fieldControlId = useContext(FieldControlIdContext);
  const filledRatio = max > min ? Math.max(0, Math.min((value - min) / (max - min), 1)) : 0;
  const readout = format ? format(value) : String(value);
  return (
    <div className={muted ? 'ui-slider ui-slider--muted' : 'ui-slider'} style={{ '--ui-slider-ratio': filledRatio } as CSSProperties}>
      <input
        id={fieldControlId}
        className="ui-slider__input"
        type="range"
        aria-label={label}
        aria-valuetext={readout}
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(Number(event.currentTarget.value))}
      />
      {hideValue ? null : <output className="ui-slider__value">{readout}</output>}
    </div>
  );
}

/** Index the roving radio focus moves to for `key`, or -1 when the key is not a navigation key. */
function radioIndexAfterKey(key: string, selectedIndex: number, count: number, columns: number): number {
  const current = Math.max(selectedIndex, 0);
  const singleAxis = columns <= 1 || columns >= count;
  switch (key) {
    case 'ArrowRight':
      return selectedIndex < 0 ? 0 : (current + 1) % count;
    case 'ArrowLeft':
      return (current - 1 + count) % count;
    case 'ArrowDown':
      if (singleAxis) return selectedIndex < 0 ? 0 : (current + 1) % count;
      return current + columns < count ? current + columns : current;
    case 'ArrowUp':
      if (singleAxis) return (current - 1 + count) % count;
      return current - columns >= 0 ? current - columns : current;
    case 'Home':
      return 0;
    case 'End':
      return count - 1;
    default:
      return -1;
  }
}

export interface SegmentedProps<T extends string | number> {
  value: T;
  options: { value: T; label: ReactNode; disabled?: boolean }[];
  onChange: (v: T) => void;
  label: string;
  disabled?: boolean;
  size?: 'sm' | 'md';
}

/** Single-choice switcher with equal-width segments. Arrow keys move the selection (radio-group behaviour). */
export function Segmented<T extends string | number>({ value, options, onChange, label, disabled = false, size = 'md' }: SegmentedProps<T>) {
  const selectedIndex = options.findIndex((option) => option.value === value);
  const selectWithKeys = (event: KeyboardEvent<HTMLDivElement>) => {
    const nextIndex = radioIndexAfterKey(event.key, selectedIndex, options.length, options.length);
    if (nextIndex < 0) return;
    event.preventDefault();
    if (nextIndex === selectedIndex || options[nextIndex].disabled) return;
    onChange(options[nextIndex].value);
    (event.currentTarget.children[nextIndex] as HTMLElement).focus();
  };
  return (
    <div
      className={`ui-seg ui-seg--${size}`}
      role="radiogroup"
      aria-label={label}
      aria-disabled={disabled || undefined}
      style={{ '--ui-seg-count': options.length, '--ui-seg-index': Math.max(selectedIndex, 0) } as CSSProperties}
      onKeyDown={selectWithKeys}
    >
      {options.map((option, index) => (
        <button
          key={String(option.value)}
          type="button"
          role="radio"
          aria-checked={index === selectedIndex}
          tabIndex={index === selectedIndex || (selectedIndex < 0 && index === 0) ? 0 : -1}
          className="ui-seg__opt"
          disabled={disabled || option.disabled}
          onClick={() => {
            if (index !== selectedIndex) onChange(option.value);
          }}
        >
          {option.label}
        </button>
      ))}
      {selectedIndex >= 0 ? <span className="ui-seg__thumb" aria-hidden="true" /> : null}
    </div>
  );
}

const LANGUAGE_OPTIONS = LANGUAGES.map(({ value, label }) => ({
  value,
  label: (
    <>
      <span aria-hidden="true">{LANGUAGE_SHORT_LABELS[value]}</span>
      <span className="visually-hidden" lang={value}>
        {label}
      </span>
    </>
  ),
}));

/** Compact app-wide language switch (EN | KO); every screen re-renders in place. */
export function LanguageSwitch({ size = 'md' }: { size?: SegmentedProps<Language>['size'] }) {
  const language = useLanguage();
  return <Segmented<Language> size={size} label={uiMessages[language].language} value={language} options={LANGUAGE_OPTIONS} onChange={setLanguage} />;
}

export interface ChoiceGridProps<Option extends { value: string; label: string }> {
  /** Selected value; null (or a value not in `options`) leaves nothing selected. */
  value: Option['value'] | null;
  /** Options may carry extra fields for `renderOption`. */
  options: readonly Option[];
  onChange: (v: Option['value']) => void;
  /** Accessible name of the group. */
  label: string;
  columns?: number;
  /** Visual content of one card. The card itself is the radio button and is named by `option.label`. */
  renderOption: (option: Option, selected: boolean) => ReactNode;
  className?: string;
}

/** Radio group laid out as a grid of custom cards (map styles, fonts). Arrow keys move in two dimensions. */
export function ChoiceGrid<Option extends { value: string; label: string }>({ value, options, onChange, label, columns = 3, renderOption, className = '' }: ChoiceGridProps<Option>) {
  const selectedIndex = options.findIndex((option) => option.value === value);
  const selectWithKeys = (event: KeyboardEvent<HTMLDivElement>) => {
    const nextIndex = radioIndexAfterKey(event.key, selectedIndex, options.length, columns);
    if (nextIndex < 0) return;
    event.preventDefault();
    if (nextIndex === selectedIndex) return;
    onChange(options[nextIndex].value);
    (event.currentTarget.children[nextIndex] as HTMLElement).focus();
  };
  return (
    <div className={`ui-choices ${className}`} role="radiogroup" aria-label={label} style={{ '--ui-choices-columns': columns } as CSSProperties} onKeyDown={selectWithKeys}>
      {options.map((option, index) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={index === selectedIndex}
          aria-label={option.label}
          tabIndex={index === selectedIndex || (selectedIndex < 0 && index === 0) ? 0 : -1}
          className="ui-choice"
          onClick={() => {
            if (index !== selectedIndex) onChange(option.value);
          }}
        >
          {renderOption(option, index === selectedIndex)}
        </button>
      ))}
    </div>
  );
}

export interface SelectProps<T extends string> {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  label: string;
  disabled?: boolean;
}

export function Select<T extends string>({ value, options, onChange, label, disabled = false }: SelectProps<T>) {
  const fieldControlId = useContext(FieldControlIdContext);
  return (
    <span className="ui-select-wrap">
      <select id={fieldControlId} className="ui-select" aria-label={label} value={value} disabled={disabled} onChange={(event) => onChange(event.currentTarget.value as T)}>
        {options.map((option) => (
          <option key={option.value} value={option.value}>{option.label}</option>
        ))}
      </select>
      <Icon name="chevron" size={14} className="ui-select__chevron" />
    </span>
  );
}

export interface ToggleProps {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  disabled?: boolean;
  /** Secondary line under the label. */
  hint?: ReactNode;
  /** Render only the switch; `label` still names it for assistive tech. */
  hideLabel?: boolean;
}

/** On/off switch (a checkbox with role="switch"): the whole row is the click target, label left, switch right. */
export function Toggle({ checked, onChange, label, disabled = false, hint, hideLabel = false }: ToggleProps) {
  return (
    <label className={hideLabel ? 'ui-toggle ui-toggle--bare' : 'ui-toggle'}>
      {hideLabel ? null : (
        <span className="ui-toggle__text">
          <span className="ui-toggle__label">{label}</span>
          {hint ? <span className="ui-toggle__hint">{hint}</span> : null}
        </span>
      )}
      <input
        className="ui-toggle__input"
        type="checkbox"
        role="switch"
        aria-label={hideLabel ? label : undefined}
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.currentTarget.checked)}
      />
      <span className="ui-toggle__track" aria-hidden="true">
        <span className="ui-toggle__thumb" />
      </span>
    </label>
  );
}

/* ---------------------------------------------------------------- Text-like inputs */

const HEX_COLOR_PATTERN = /^#?(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

/** '#ABC', 'abc' or 'AABBCC' -> '#aabbcc'; null when the text is not a 3- or 6-digit hex colour. */
function normalizeHexColor(text: string): string | null {
  const trimmed = text.trim();
  if (!HEX_COLOR_PATTERN.test(trimmed)) return null;
  const digits = trimmed.replace('#', '').toLowerCase();
  return digits.length === 3 ? `#${digits[0]}${digits[0]}${digits[1]}${digits[1]}${digits[2]}${digits[2]}` : `#${digits}`;
}

export interface ColorInputProps {
  /** '#rrggbb' */
  value: string;
  onChange: (v: string) => void;
  label: string;
  disabled?: boolean;
}

/** Swatch (opens the system colour picker) plus an editable hex field. Emits lower-case '#rrggbb'. */
export function ColorInput({ value, onChange, label, disabled = false }: ColorInputProps) {
  const [hexDraft, setHexDraft] = useState<string | null>(null);
  const color = normalizeHexColor(value) ?? '#000000';
  const draftIsInvalid = hexDraft !== null && normalizeHexColor(hexDraft) === null;
  const commitDraft = () => {
    if (hexDraft === null) return;
    const typedColor = normalizeHexColor(hexDraft);
    if (typedColor && typedColor !== color) onChange(typedColor);
    setHexDraft(null);
  };
  return (
    <div className="ui-color" aria-disabled={disabled || undefined} data-invalid={draftIsInvalid || undefined}>
      <span className="ui-color__swatch" style={{ '--ui-color-value': color } as CSSProperties}>
        <input type="color" aria-label={label} value={color} disabled={disabled} onChange={(event) => onChange(event.currentTarget.value)} />
      </span>
      <input
        className="ui-color__hex"
        type="text"
        aria-label={`${label} HEX`}
        aria-invalid={draftIsInvalid || undefined}
        value={hexDraft ?? color.toUpperCase()}
        maxLength={7}
        spellCheck={false}
        autoComplete="off"
        disabled={disabled}
        onChange={(event) => {
          const typedText = event.currentTarget.value;
          setHexDraft(typedText);
          // Six digits are unambiguous, so apply them live; three-digit shorthand waits for Enter/blur.
          const typedColor = typedText.replace('#', '').length === 6 ? normalizeHexColor(typedText) : null;
          if (typedColor && typedColor !== color) onChange(typedColor);
        }}
        onBlur={commitDraft}
        onKeyDown={(event) => {
          if (event.key === 'Enter') commitDraft();
          else if (event.key === 'Escape') setHexDraft(null);
        }}
      />
    </div>
  );
}

export type TextInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'size'> & {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  label: string;
  /** Error styling + aria-invalid. Pair with `Field error` for the message. */
  invalid?: boolean;
  ref?: Ref<HTMLInputElement>;
};

export function TextInput({ value, onChange, label, invalid = false, className = '', id, ...rest }: TextInputProps) {
  const fieldControlId = useContext(FieldControlIdContext);
  return (
    <input
      id={id ?? fieldControlId}
      className={`ui-input ${className}`}
      aria-label={label}
      aria-invalid={invalid || undefined}
      value={value}
      onChange={(event) => onChange(event.currentTarget.value)}
      {...rest}
    />
  );
}

export interface NumberInputProps {
  value: number;
  onChange: (v: number) => void;
  label: string;
  min?: number;
  max?: number;
  /** Arrow keys and the stepper buttons move by this much (Shift: ×10). Also fixes the shown decimals. */
  step?: number;
  /** Unit shown after the number, e.g. 's'. */
  suffix?: string;
  disabled?: boolean;
}

/** Numeric field with stepper. Typing commits on Enter or blur; out-of-range values are clamped. */
export function NumberInput({ value, onChange, label, min = Number.NEGATIVE_INFINITY, max = Number.POSITIVE_INFINITY, step = 1, suffix, disabled = false }: NumberInputProps) {
  const copy = useMessages(uiMessages);
  const fieldControlId = useContext(FieldControlIdContext);
  const [draft, setDraft] = useState<string | null>(null);
  const decimals = (String(step).split('.')[1] ?? '').length;
  const emit = (candidate: number) => {
    const next = Number(Math.max(min, Math.min(candidate, max)).toFixed(decimals));
    if (next !== value) onChange(next);
  };
  const commitDraft = () => {
    if (draft === null) return;
    const typedNumber = Number(draft.replace(',', '.'));
    if (draft.trim() !== '' && Number.isFinite(typedNumber)) emit(typedNumber);
    setDraft(null);
  };
  const stepBy = (steps: number) => {
    setDraft(null);
    emit(value + steps * step);
  };
  return (
    <div className="ui-number" aria-disabled={disabled || undefined}>
      <input
        id={fieldControlId}
        className="ui-number__input"
        type="text"
        inputMode="decimal"
        role="spinbutton"
        aria-label={label}
        aria-valuenow={value}
        aria-valuemin={Number.isFinite(min) ? min : undefined}
        aria-valuemax={Number.isFinite(max) ? max : undefined}
        autoComplete="off"
        value={draft ?? value.toFixed(decimals)}
        disabled={disabled}
        onChange={(event) => setDraft(event.currentTarget.value)}
        onBlur={commitDraft}
        onKeyDown={(event) => {
          if (event.key === 'Enter') commitDraft();
          else if (event.key === 'Escape') setDraft(null);
          else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
            event.preventDefault();
            stepBy((event.key === 'ArrowUp' ? 1 : -1) * (event.shiftKey ? 10 : 1));
          }
        }}
      />
      {suffix ? <span className="ui-number__suffix">{suffix}</span> : null}
      <span className="ui-number__steppers">
        <button type="button" tabIndex={-1} aria-label={copy.increase(label)} disabled={disabled || value >= max} onClick={() => stepBy(1)}>
          <Icon name="chevron" size={10} />
        </button>
        <button type="button" tabIndex={-1} aria-label={copy.decrease(label)} disabled={disabled || value <= min} onClick={() => stepBy(-1)}>
          <Icon name="chevron" size={10} />
        </button>
      </span>
    </div>
  );
}

/* ---------------------------------------------------------------- Status */

export function Spinner({ size = 16, label }: { size?: number; /** Announced to assistive tech; omit when a visible label says the same. */ label?: string }) {
  return <span className="ui-spinner" role={label ? 'status' : undefined} aria-label={label} aria-hidden={label ? undefined : true} style={{ width: size, height: size }} />;
}

export interface ProgressProps {
  /** 0..1, or null while the amount of work is unknown. */
  value: number | null;
  label: string;
}

export function Progress({ value, label }: ProgressProps) {
  const fraction = value === null ? null : Math.max(0, Math.min(value, 1));
  return (
    <div
      className="ui-progress"
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={fraction === null ? undefined : Math.round(fraction * 100)}
      data-indeterminate={fraction === null || undefined}
    >
      <div className="ui-progress__fill" style={fraction === null ? undefined : { transform: `scaleX(${fraction})` }} />
    </div>
  );
}

export interface NoticeProps {
  tone?: 'info' | 'success' | 'warning' | 'danger';
  children: ReactNode;
}

const NOTICE_ICON: Record<NonNullable<NoticeProps['tone']>, IconName> = { info: 'info', success: 'check', warning: 'warning', danger: 'warning' };

/** Inline message block. `danger` is announced immediately (role="alert"); other tones are polite. */
export function Notice({ tone = 'info', children }: NoticeProps) {
  return (
    <div className={`ui-notice ui-notice--${tone}`} role={tone === 'danger' ? 'alert' : 'status'}>
      <Icon name={NOTICE_ICON[tone]} size={16} />
      <div className="ui-notice__body">{children}</div>
    </div>
  );
}
