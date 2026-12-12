import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Icon, type IconName } from '../ui';

interface MenuOption<T extends string> {
  value: T;
  label: string;
  icon?: IconName;
}

interface MenuPickerProps<T extends string> {
  value: T;
  options: MenuOption<T>[];
  onChange: (value: T) => void;
  label: string;
  /** Short caption shown before the value when the value alone would be ambiguous. */
  prefix?: string;
  /** Short tag after the value, such as "Auto"; also read out with the value. */
  hint?: string;
  /** Only the value's icon shows; its name stays in the accessible label and the list. */
  compact?: boolean;
}

const GAP = 4;
const EDGE = 8;
/** Longer lists (transport, vehicles) become a 3-column tile grid so the popup stays short on phones. */
const GRID_COLUMNS = 3;
const GRID_MIN_OPTIONS = 6;

/** Compact listbox on the Popover API: top layer (never clipped by the scrolling sidebar), light dismiss and Escape for free. */
export function MenuPicker<T extends string>({ value, options, onChange, label, prefix, hint, compact = false }: MenuPickerProps<T>) {
  const popoverId = useId();
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const current = options.find((option) => option.value === value) ?? options[0];
  const isGrid = options.length >= GRID_MIN_OPTIONS;

  useLayoutEffect(() => {
    const list = listRef.current;
    const button = buttonRef.current;
    if (!open || !list || !button) return;
    // `open` flips in beforetoggle, while the list is still display:none. The next frame is the first moment it can be
    // measured and focused, and it still runs before the list's first paint.
    const frame = requestAnimationFrame(() => {
      const anchor = button.getBoundingClientRect();
      const fitsBelow = anchor.bottom + GAP + list.offsetHeight <= window.innerHeight - EDGE;
      list.style.top = `${fitsBelow ? anchor.bottom + GAP : Math.max(EDGE, anchor.top - GAP - list.offsetHeight)}px`;
      list.style.left = `${Math.max(EDGE, Math.min(anchor.left, window.innerWidth - list.offsetWidth - EDGE))}px`;
      list.querySelector<HTMLElement>('[aria-selected="true"]')?.focus({ preventScroll: true });
    });

    // The list is positioned once against the button, so it closes rather than drift when anything scrolls.
    const close = () => list.hidePopover();
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [open]);

  const moveFocus = (event: KeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="option"]'));
    const index = items.indexOf(document.activeElement as HTMLElement);
    let next = -1;
    if (event.key === 'ArrowDown') next = isGrid ? Math.min(items.length - 1, index + GRID_COLUMNS) : (index + 1) % items.length;
    else if (event.key === 'ArrowUp') next = isGrid ? Math.max(0, index - GRID_COLUMNS) : (index - 1 + items.length) % items.length;
    else if (isGrid && event.key === 'ArrowRight') next = (index + 1) % items.length;
    else if (isGrid && event.key === 'ArrowLeft') next = (index - 1 + items.length) % items.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = items.length - 1;
    else if (event.key === 'Tab') event.currentTarget.hidePopover();
    if (next < 0) return;
    event.preventDefault();
    items[next].focus();
  };

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className="menu-picker"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`${label}: ${current.label}${hint ? ` (${hint})` : ''}`}
        title={label}
        popoverTarget={popoverId}
      >
        {current.icon ? <Icon name={current.icon} size={16} /> : null}
        {prefix ? <span className="menu-picker__prefix">{prefix}</span> : null}
        {compact && current.icon ? null : <span className="menu-picker__value">{current.label}</span>}
        {hint ? <span className="menu-picker__hint">{hint}</span> : null}
        <Icon name="chevron" size={12} />
      </button>
      <div
        ref={listRef}
        id={popoverId}
        popover="auto"
        role="listbox"
        aria-label={label}
        className="menu-picker__list"
        data-layout={isGrid ? 'grid' : undefined}
        onBeforeToggle={(event) => {
          const anchor = buttonRef.current?.getBoundingClientRect();
          if (event.newState === 'open' && anchor) {
            // Usual spot, set before the list is displayed; the effect above refines it once it can be measured.
            event.currentTarget.style.top = `${anchor.bottom + GAP}px`;
            event.currentTarget.style.left = `${anchor.left}px`;
          }
          setOpen(event.newState === 'open');
        }}
        onKeyDown={moveFocus}
      >
        {open
          ? options.map((option) => (
              <button
                key={option.value}
                type="button"
                role="option"
                aria-selected={option.value === value}
                className="menu-picker__option"
                onClick={() => {
                  listRef.current?.hidePopover();
                  if (option.value !== value) onChange(option.value);
                }}
              >
                {option.icon ? <Icon name={option.icon} size={16} /> : null}
                <span>{option.label}</span>
                {option.value === value ? <Icon name="check" size={14} /> : null}
              </button>
            ))
          : null}
      </div>
    </>
  );
}
