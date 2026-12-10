import { useRef, useState, type InputHTMLAttributes } from 'react';

type InlineTextProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'onBlur' | 'onKeyDown'> & {
  value: string;
  label: string;
  onCommit: (value: string) => void;
};

/** Text that edits in place: commits on Enter or blur (one undo step per edit), Escape restores the old value. */
export function InlineText({ value, label, onCommit, className = '', ...rest }: InlineTextProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const cancelled = useRef(false);
  return (
    <input
      {...rest}
      className={`inline-text ${className}`}
      aria-label={label}
      value={draft ?? value}
      spellCheck={false}
      autoComplete="off"
      onChange={(event) => setDraft(event.currentTarget.value)}
      onBlur={() => {
        const text = draft?.trim();
        if (!cancelled.current && text && text !== value) onCommit(text);
        cancelled.current = false;
        setDraft(null);
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === 'Enter') event.currentTarget.blur();
        if (event.key === 'Escape') {
          cancelled.current = true;
          event.currentTarget.blur();
        }
      }}
    />
  );
}
