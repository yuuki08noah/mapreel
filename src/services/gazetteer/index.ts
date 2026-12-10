// OWNER: search-data agent. Bundled offline place index (cities with Korean names, airports, countries).
import type { Place } from '../geocode';

/** Starts loading the index chunk; safe to call repeatedly (e.g. on search focus). */
export function preloadGazetteer(): Promise<void> {
  throw new Error('not implemented');
}

export function isGazetteerReady(): boolean {
  return false;
}

/** Synchronous prefix/fuzzy search over the loaded index; [] until loaded. Handles partial Hangul syllables typed through an IME ("도ㅋ" matches 도쿄). */
export function searchLocalPlaces(_query: string, _limit = 8): Place[] {
  return [];
}
