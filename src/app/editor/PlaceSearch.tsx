import { useSyncExternalStore } from 'react';
import { PlaceSearchDropdown } from './search/PlaceSearchDropdown';
import { PlaceSearchSheet } from './search/PlaceSearchSheet';
import './placeSearch.css';

/** Narrow screens and touch devices search in a full-screen sheet: a dropdown would end up under the on-screen keyboard. */
const SHEET_LAYOUT = '(max-width: 900px), (pointer: coarse)';

function subscribeToLayout(onChange: () => void): () => void {
  const layout = window.matchMedia(SHEET_LAYOUT);
  layout.addEventListener('change', onChange);
  return () => layout.removeEventListener('change', onChange);
}

export function PlaceSearch() {
  const usesSheet = useSyncExternalStore(subscribeToLayout, () => window.matchMedia(SHEET_LAYOUT).matches);
  return usesSheet ? <PlaceSearchSheet /> : <PlaceSearchDropdown />;
}
