import { useRef, type RefObject, type SyntheticEvent } from 'react';
import type { Place } from '../../../services/geocode';
import type { PlaceSearchModel } from './usePlaceSearch';

interface PlacePick {
  inputRef: RefObject<HTMLInputElement | null>;
  /** Spread onto the search input. */
  compositionHandlers: { onCompositionStart: () => void; onCompositionEnd: () => void };
  /** Adds a place pressed in a list and leaves the caret in the cleared field, ready for the next one. */
  pick(place: Place): void;
}

export function usePlacePick(search: PlaceSearchModel): PlacePick {
  const inputRef = useRef<HTMLInputElement>(null);
  const composing = useRef(false);
  return {
    inputRef,
    compositionHandlers: {
      onCompositionStart: () => {
        composing.current = true;
      },
      onCompositionEnd: () => {
        composing.current = false;
      },
    },
    pick(place) {
      const input = inputRef.current;
      // An IME still composing would put its syllable back into the cleared field; leaving the field ends the composition.
      if (composing.current) input?.blur();
      search.add(place);
      input?.focus({ preventScroll: true });
    },
  };
}

/** For pointerdown/mousedown on anything pressed while typing: the press must not take focus (and the keyboard) from the field. */
export function keepFocus(event: SyntheticEvent): void {
  event.preventDefault();
}
