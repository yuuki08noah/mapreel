import { useEffect } from 'react';
import { useEditor } from '../store';

const TEXT_FREE_INPUT_TYPES: Record<string, true> = { range: true, checkbox: true, radio: true, color: true, button: true, submit: true, reset: true, file: true };

function isField(target: EventTarget | null): boolean {
  return target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement || (target instanceof HTMLElement && target.isContentEditable);
}

/** Fields where the keystroke is text entry and must stay with the field (typing, native text undo). */
export function isTextEntry(target: EventTarget | null): boolean {
  if (target instanceof HTMLInputElement) return !TEXT_FREE_INPUT_TYPES[target.type];
  return isField(target);
}

/** Space or Enter pressed on a control reached by keyboard should activate that control, not the editor shortcut. */
export function isKeyboardFocusedControl(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && target.matches('button, a[href], summary, [role="tab"], [role="radio"], [role="option"]') && target.matches(':focus-visible');
}

export function useShortcuts(): void {
  useEffect(() => {
    let swallowSpaceKeyup = false;

    const onKeyDown = (event: KeyboardEvent) => {
      // A modal dialog (export) owns the keyboard: its keys bubble up here but must not edit the film behind it.
      if (event.defaultPrevented || event.isComposing || document.querySelector('dialog:modal')) return;
      const state = useEditor.getState();
      if (!state.film) return;
      const modifier = event.metaKey || event.ctrlKey;
      const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;

      if (modifier && !event.altKey && (key === 'z' || key === 'y')) {
        if (isTextEntry(event.target)) return;
        event.preventDefault();
        if (key === 'y' || event.shiftKey) state.redo();
        else state.undo();
        return;
      }
      if (modifier || event.altKey) return;

      if (key === ' ') {
        if (isField(event.target) || isKeyboardFocusedControl(event.target)) return;
        // Also stops the click a mouse-focused button would fire on keyup.
        event.preventDefault();
        swallowSpaceKeyup = true;
        state.setPlaying(!state.playing);
      } else if (key === 'Delete' || key === 'Backspace') {
        if (isField(event.target) || state.selection?.kind !== 'stop') return;
        event.preventDefault();
        state.removeStop(state.selection.index);
      } else if (key === 'Escape') {
        if (isTextEntry(event.target) || document.querySelector(':popover-open')) return;
        if (state.previewing) state.stopPreview();
        else if (state.selection) state.select(null);
      }
    };

    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key !== ' ' || !swallowSpaceKeyup) return;
      swallowSpaceKeyup = false;
      event.preventDefault();
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, []);
}
