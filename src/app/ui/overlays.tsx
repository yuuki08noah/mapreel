// Floating surfaces: Tooltip, Popover, Menu, Dialog. All render in the browser top layer (Popover API / <dialog>),
// so they are never clipped by scrolling panels and need no portal or z-index.
import { cloneElement, useCallback, useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState } from 'react';
import type { FocusEvent, KeyboardEvent, PointerEvent, ReactElement, ReactNode, Ref } from 'react';
import { useMessages } from '../../i18n';
import { Icon, type IconName } from './icons';
import { uiMessages } from './messages';

export type Placement = 'top' | 'top-start' | 'top-end' | 'bottom' | 'bottom-start' | 'bottom-end' | 'left' | 'right';
type Side = 'top' | 'bottom' | 'left' | 'right';

const VIEWPORT_MARGIN = 8;

function sideOf(placement: Placement): Side {
  if (placement.startsWith('top')) return 'top';
  if (placement.startsWith('bottom')) return 'bottom';
  return placement as Side;
}

/** Places `floating` (position: fixed) next to `anchor`, flipping to the roomier side and clamping to the viewport. */
function positionFloating(floating: HTMLElement, anchor: Element, placement: Placement, gap: number): void {
  const anchorRect = anchor.getBoundingClientRect();
  const width = floating.offsetWidth;
  const height = floating.offsetHeight;
  const viewportWidth = document.documentElement.clientWidth;
  const viewportHeight = document.documentElement.clientHeight;
  const spaceAbove = anchorRect.top - gap - VIEWPORT_MARGIN;
  const spaceBelow = viewportHeight - anchorRect.bottom - gap - VIEWPORT_MARGIN;
  const spaceLeft = anchorRect.left - gap - VIEWPORT_MARGIN;
  const spaceRight = viewportWidth - anchorRect.right - gap - VIEWPORT_MARGIN;

  let side = sideOf(placement);
  if (side === 'top' && height > spaceAbove && spaceBelow > spaceAbove) side = 'bottom';
  else if (side === 'bottom' && height > spaceBelow && spaceAbove > spaceBelow) side = 'top';
  else if (side === 'left' && width > spaceLeft && spaceRight > spaceLeft) side = 'right';
  else if (side === 'right' && width > spaceRight && spaceLeft > spaceRight) side = 'left';

  let left: number;
  let top: number;
  if (side === 'top' || side === 'bottom') {
    top = side === 'top' ? anchorRect.top - gap - height : anchorRect.bottom + gap;
    if (placement.endsWith('-start')) left = anchorRect.left;
    else if (placement.endsWith('-end')) left = anchorRect.right - width;
    else left = anchorRect.left + (anchorRect.width - width) / 2;
  } else {
    left = side === 'left' ? anchorRect.left - gap - width : anchorRect.right + gap;
    top = anchorRect.top + (anchorRect.height - height) / 2;
  }
  floating.style.left = `${Math.round(Math.max(VIEWPORT_MARGIN, Math.min(left, viewportWidth - width - VIEWPORT_MARGIN)))}px`;
  floating.style.top = `${Math.round(Math.max(VIEWPORT_MARGIN, Math.min(top, viewportHeight - height - VIEWPORT_MARGIN)))}px`;
  floating.dataset.side = side;
}

function showInTopLayer(element: HTMLElement): void {
  if (typeof element.showPopover === 'function' && !element.matches(':popover-open')) element.showPopover();
}

function assignRef<T>(ref: Ref<T> | undefined, value: T | null): void {
  if (typeof ref === 'function') ref(value);
  else if (ref) ref.current = value;
}

/* ---------------------------------------------------------------- Tooltip */

const TOOLTIP_HOVER_DELAY_MS = 800;
const TOOLTIP_LEAVE_GRACE_MS = 120;
/** Moving between neighbouring controls right after a tooltip closed shows the next one without the delay. */
const TOOLTIP_WARM_WINDOW_MS = 400;
let lastTooltipClosedAt = Number.NEGATIVE_INFINITY;

interface TooltipAnchorProps {
  ref?: Ref<HTMLElement>;
  'aria-describedby'?: string;
  onPointerEnter?: (event: PointerEvent<HTMLElement>) => void;
  onPointerLeave?: (event: PointerEvent<HTMLElement>) => void;
  onPointerDown?: (event: PointerEvent<HTMLElement>) => void;
  onFocus?: (event: FocusEvent<HTMLElement>) => void;
  onBlur?: (event: FocusEvent<HTMLElement>) => void;
}

export interface TooltipProps {
  /** Tooltip text. Falsy content renders the child untouched. */
  content: ReactNode;
  /** A single element that forwards `ref` and pointer/focus handlers to a DOM node (any DOM element, Button, IconButton). */
  children: ReactElement<TooltipAnchorProps>;
  placement?: Placement;
  disabled?: boolean;
}

/** Hover shows after 800 ms, keyboard focus shows immediately. Hoverable, and dismissed by Escape, press or scroll. */
export function Tooltip({ content, children, placement = 'top', disabled = false }: TooltipProps) {
  const [open, setOpen] = useState(false);
  const tooltipId = useId();
  const anchorRef = useRef<HTMLElement | null>(null);
  const tooltipRef = useRef<HTMLSpanElement | null>(null);
  const timerRef = useRef(0);
  const childProps = children.props;
  const childRef = childProps.ref;

  const schedule = (nextOpen: boolean, delay: number) => {
    window.clearTimeout(timerRef.current);
    if (delay <= 0) setOpen(nextOpen);
    else timerRef.current = window.setTimeout(setOpen, delay, nextOpen);
  };

  useEffect(() => () => window.clearTimeout(timerRef.current), []);

  useLayoutEffect(() => {
    if (!open) return;
    const tooltip = tooltipRef.current;
    const anchor = anchorRef.current;
    if (!tooltip || !anchor) return;
    showInTopLayer(tooltip);
    positionFloating(tooltip, anchor, placement, 6);
    const dismiss = () => setOpen(false);
    // Focusing an off-screen control scrolls it into view; the tooltip must follow, not vanish.
    const follow = () => positionFloating(tooltip, anchor, placement, 6);
    const dismissOnEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') dismiss();
    };
    window.addEventListener('scroll', follow, true);
    window.addEventListener('resize', dismiss);
    document.addEventListener('keydown', dismissOnEscape, true);
    return () => {
      window.removeEventListener('scroll', follow, true);
      window.removeEventListener('resize', dismiss);
      document.removeEventListener('keydown', dismissOnEscape, true);
      lastTooltipClosedAt = performance.now();
    };
  }, [open, placement]);

  const setAnchor = useCallback(
    (element: HTMLElement | null) => {
      anchorRef.current = element;
      assignRef(childRef, element);
    },
    [childRef],
  );

  if (disabled || !content) return children;

  return (
    <>
      {cloneElement(children, {
        ref: setAnchor,
        'aria-describedby': open ? tooltipId : childProps['aria-describedby'],
        onPointerEnter: (event) => {
          childProps.onPointerEnter?.(event);
          if (event.pointerType === 'touch') return;
          schedule(true, performance.now() - lastTooltipClosedAt < TOOLTIP_WARM_WINDOW_MS ? 0 : TOOLTIP_HOVER_DELAY_MS);
        },
        onPointerLeave: (event) => {
          childProps.onPointerLeave?.(event);
          schedule(false, TOOLTIP_LEAVE_GRACE_MS);
        },
        onPointerDown: (event) => {
          childProps.onPointerDown?.(event);
          schedule(false, 0);
        },
        onFocus: (event) => {
          childProps.onFocus?.(event);
          if (event.target.matches(':focus-visible')) schedule(true, 0);
        },
        onBlur: (event) => {
          childProps.onBlur?.(event);
          schedule(false, 0);
        },
      })}
      {open ? (
        <span
          ref={tooltipRef}
          id={tooltipId}
          role="tooltip"
          popover="manual"
          className="ui-floating ui-tooltip"
          onPointerEnter={() => schedule(true, 0)}
          onPointerLeave={() => schedule(false, TOOLTIP_LEAVE_GRACE_MS)}
        >
          {content}
        </span>
      ) : null}
    </>
  );
}

/* ---------------------------------------------------------------- Popover */

const FOCUSABLE_SELECTOR =
  '[data-autofocus], [aria-checked="true"]:not(:disabled), button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

/** Spread onto the trigger element (a Button, IconButton or plain <button>). */
export interface PopoverTriggerProps {
  ref: (element: HTMLElement | null) => void;
  onClick: () => void;
  'aria-expanded': boolean;
  'aria-haspopup': 'dialog' | 'menu' | 'listbox';
  'aria-controls': string | undefined;
}

export interface PopoverProps {
  /** Renders the trigger; spread the received props onto it. */
  trigger: (props: PopoverTriggerProps) => ReactNode;
  /** Floating content, or a function receiving `close`. Mounted only while open. */
  children: ReactNode | ((close: () => void) => ReactNode);
  /** Accessible name of the floating surface. */
  label: string;
  placement?: Placement;
  /** Controlled open state; omit to let the popover manage it. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Make the surface at least as wide as the trigger (select-like popovers). */
  matchTriggerWidth?: boolean;
  role?: 'dialog' | 'menu' | 'listbox';
  className?: string;
}

/** Click-triggered floating surface. Closes on outside press, Escape (focus returns to the trigger) or focus leaving it. */
export function Popover({ trigger, children, label, placement = 'bottom-start', open, onOpenChange, matchTriggerWidth = false, role = 'dialog', className }: PopoverProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const isOpen = open ?? uncontrolledOpen;
  const surfaceId = useId();
  const triggerRef = useRef<HTMLElement | null>(null);
  const surfaceRef = useRef<HTMLDivElement | null>(null);

  const setOpen = (nextOpen: boolean) => {
    if (open === undefined) setUncontrolledOpen(nextOpen);
    onOpenChange?.(nextOpen);
  };
  const dismiss = useEffectEvent((restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus({ preventScroll: true });
  });
  const close = () => {
    setOpen(false);
    triggerRef.current?.focus({ preventScroll: true });
  };

  useLayoutEffect(() => {
    if (!isOpen) return;
    const surface = surfaceRef.current;
    const triggerElement = triggerRef.current;
    if (!surface || !triggerElement) return;
    if (matchTriggerWidth) surface.style.minWidth = `${triggerElement.offsetWidth}px`;
    showInTopLayer(surface);
    const reposition = () => positionFloating(surface, triggerElement, placement, 4);
    reposition();
    (surface.querySelector<HTMLElement>(FOCUSABLE_SELECTOR) ?? surface).focus({ preventScroll: true });

    const dismissOnOutsidePress = (event: globalThis.PointerEvent) => {
      const target = event.target as Node;
      if (!surface.contains(target) && !triggerElement.contains(target)) dismiss(false);
    };
    const dismissOnEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      // Keeps an enclosing popover or modal dialog from also handling this Escape.
      event.preventDefault();
      event.stopPropagation();
      dismiss(true);
    };
    document.addEventListener('pointerdown', dismissOnOutsidePress, true);
    surface.addEventListener('keydown', dismissOnEscape);
    window.addEventListener('resize', reposition);
    window.addEventListener('scroll', reposition, true);
    return () => {
      document.removeEventListener('pointerdown', dismissOnOutsidePress, true);
      surface.removeEventListener('keydown', dismissOnEscape);
      window.removeEventListener('resize', reposition);
      window.removeEventListener('scroll', reposition, true);
    };
  }, [isOpen, placement, matchTriggerWidth]);

  const closeWhenFocusLeaves = (event: FocusEvent<HTMLDivElement>) => {
    const nextFocused = event.relatedTarget as Node | null;
    if (nextFocused && !event.currentTarget.contains(nextFocused) && !triggerRef.current?.contains(nextFocused)) setOpen(false);
  };

  const setTrigger = useCallback((element: HTMLElement | null) => {
    triggerRef.current = element;
  }, []);

  return (
    <>
      {trigger({
        ref: setTrigger,
        onClick: () => setOpen(!isOpen),
        'aria-expanded': isOpen,
        'aria-haspopup': role,
        'aria-controls': isOpen ? surfaceId : undefined,
      })}
      {isOpen ? (
        <div
          ref={surfaceRef}
          id={surfaceId}
          role={role}
          aria-label={label}
          popover="manual"
          tabIndex={-1}
          className={className ? `ui-floating ui-popover ${className}` : 'ui-floating ui-popover'}
          onBlur={closeWhenFocusLeaves}
        >
          {typeof children === 'function' ? children(close) : children}
        </div>
      ) : null}
    </>
  );
}

/* ---------------------------------------------------------------- Menu */

export interface MenuItem {
  id: string;
  label: ReactNode;
  icon?: IconName;
  /** Right-aligned secondary text (shortcut, current value). */
  hint?: ReactNode;
  danger?: boolean;
  disabled?: boolean;
  /** When defined the item is a check item and shows a check mark while true. */
  checked?: boolean;
  onSelect: () => void;
}

export type MenuEntry = MenuItem | 'separator';

export interface MenuProps {
  /** Renders the trigger; spread the received props onto it. */
  trigger: (props: PopoverTriggerProps) => ReactNode;
  items: MenuEntry[];
  /** Accessible name of the menu. */
  label: string;
  placement?: Placement;
}

/** Action menu: arrow keys / Home / End move, Enter or Space selects, Escape closes. Selecting closes the menu. */
export function Menu({ trigger, items, label, placement = 'bottom-start' }: MenuProps) {
  const moveFocus = (event: KeyboardEvent<HTMLDivElement>) => {
    const key = event.key;
    if (key !== 'ArrowDown' && key !== 'ArrowUp' && key !== 'Home' && key !== 'End') return;
    const enabledItems = event.currentTarget.querySelectorAll<HTMLElement>('.ui-menu__item:not(:disabled)');
    if (enabledItems.length === 0) return;
    let currentIndex = -1;
    for (let index = 0; index < enabledItems.length; index += 1) {
      if (enabledItems[index] === document.activeElement) currentIndex = index;
    }
    let nextIndex = 0;
    if (key === 'ArrowDown') nextIndex = (currentIndex + 1) % enabledItems.length;
    else if (key === 'ArrowUp') nextIndex = (currentIndex - 1 + enabledItems.length) % enabledItems.length;
    else if (key === 'End') nextIndex = enabledItems.length - 1;
    event.preventDefault();
    enabledItems[nextIndex].focus();
  };

  return (
    <Popover trigger={trigger} label={label} placement={placement} role="menu" className="ui-menu">
      {(close) => (
        <div role="none" className="ui-menu__list" onKeyDown={moveFocus}>
          {items.map((entry, index) =>
            entry === 'separator' ? (
              <div key={`separator-${index}`} role="separator" className="ui-menu__separator" />
            ) : (
              <button
                key={entry.id}
                type="button"
                role={entry.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
                aria-checked={entry.checked}
                className={entry.danger ? 'ui-menu__item ui-menu__item--danger' : 'ui-menu__item'}
                disabled={entry.disabled}
                onClick={() => {
                  close();
                  entry.onSelect();
                }}
              >
                <span className="ui-menu__icon">
                  {entry.checked ? <Icon name="check" size={16} /> : entry.icon && entry.checked === undefined ? <Icon name={entry.icon} size={16} /> : null}
                </span>
                <span className="ui-menu__label">{entry.label}</span>
                {entry.hint ? <span className="ui-menu__hint">{entry.hint}</span> : null}
              </button>
            ),
          )}
        </div>
      )}
    </Popover>
  );
}

/* ---------------------------------------------------------------- Dialog */

export interface DialogProps {
  open: boolean;
  /** Requested by Escape, a backdrop click or the close button; never fires while `dismissible` is false. */
  onClose: () => void;
  title: string;
  children: ReactNode;
  /** Right-aligned action row under the body. */
  footer?: ReactNode;
  /** False locks the dialog open (e.g. while a job runs): no close button, Escape and backdrop do nothing. */
  dismissible?: boolean;
  size?: 'sm' | 'md' | 'lg';
  closeLabel?: string;
}

/** Modal dialog on the native <dialog>: focus trap, inert page and top-layer stacking come from the platform. */
export function Dialog({ open, onClose, title, children, footer, dismissible = true, size = 'md', closeLabel }: DialogProps) {
  const copy = useMessages(uiMessages);
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const pressStartedOnBackdropRef = useRef(false);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !dialog) return;
    if (!dialog.open) dialog.showModal();
    // showModal() focuses the first tabbable element, which is the close button; start in the content instead.
    const initialFocus =
      dialog.querySelector<HTMLElement>('[data-autofocus]') ??
      dialog.querySelector<HTMLElement>(':is(.ui-dialog__body, .ui-dialog__foot) :is(button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled))') ??
      dialog.querySelector<HTMLElement>('.ui-dialog__surface');
    initialFocus?.focus({ preventScroll: true });
    return () => {
      if (dialog.open) dialog.close();
    };
  }, [open]);

  if (!open) return null;

  const requestClose = () => {
    if (dismissible) onClose();
  };
  const reopenIfForcedClosed = () => {
    // Browsers may force-close on a repeated Escape; React state still says open, so put it back.
    const dialog = dialogRef.current;
    if (dialog && dialog.isConnected && !dialog.open) dialog.showModal();
  };

  return (
    <dialog
      ref={dialogRef}
      className={`ui-dialog ui-dialog--${size}`}
      aria-labelledby={titleId}
      closedby={dismissible ? 'closerequest' : 'none'}
      onCancel={(event) => {
        event.preventDefault();
        requestClose();
      }}
      onClose={reopenIfForcedClosed}
      onMouseDown={(event) => {
        pressStartedOnBackdropRef.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        if (pressStartedOnBackdropRef.current && event.target === event.currentTarget) requestClose();
      }}
    >
      <div className="ui-dialog__surface" tabIndex={-1}>
        <header className="ui-dialog__head">
          <h2 id={titleId} className="ui-dialog__title">{title}</h2>
          {dismissible ? (
            <button type="button" className="ui-icon-btn ui-icon-btn--md" aria-label={closeLabel ?? copy.close} onClick={onClose}>
              <Icon name="close" size={16} />
            </button>
          ) : null}
        </header>
        <div className="ui-dialog__body">{children}</div>
        {footer ? <footer className="ui-dialog__foot">{footer}</footer> : null}
      </div>
    </dialog>
  );
}
