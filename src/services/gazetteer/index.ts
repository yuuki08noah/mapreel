// Bundled offline place index (cities with Korean names, airports, passenger ports, countries): answers while typing, without the network.
import type { Language } from '../../i18n';
import type { Place } from '../geocode';
import type { GazetteerIndex } from './searchIndex';

let gazetteerIndex: GazetteerIndex | null = null;
let loading: Promise<void> | null = null;

/** Starts loading the index chunk; safe to call repeatedly (e.g. on search focus). Rejects when the chunk cannot be fetched; the next call tries again. */
export function preloadGazetteer(): Promise<void> {
  loading ??= import('./placeIndex').then(
    (chunk) => {
      gazetteerIndex = chunk.gazetteerIndex;
    },
    (error: unknown) => {
      loading = null;
      throw error;
    },
  );
  return loading;
}

export function isGazetteerReady(): boolean {
  return gazetteerIndex !== null;
}

/** Synchronous search over the loaded index; [] until loaded. Best first: exact name, name prefix, word prefix, substring, each by prominence;
 *  a query one typing slip away from a name is matched when nothing else is. Case, diacritics and spaces are ignored ("sao paulo" finds São Paulo),
 *  IATA codes work ("icn"), and Hangul is matched key by key, so a syllable still being composed ("도ㅋ") finds 도쿄 and "ㄷㅋ" does too.
 *  Names in either script match whatever the language; results are named in `language` ("Osaka · Japan" or "오사카 · 일본").
 *  Airports and ports carry their `hub`; ports follow the cities they are named after unless the query names a port ("부산항", "busan port").
 *  Results are shared between calls: treat them as immutable. */
export function searchLocalPlaces(query: string, limit = 8, language: Language = 'en'): Place[] {
  return gazetteerIndex ? gazetteerIndex.search(query, limit, language) : [];
}

/** Search keys of every name (Korean, English, aliases) of a place returned by `searchLocalPlaces`; null for any other place. */
export function localPlaceNameKeys(place: Place): string[] | null {
  return gazetteerIndex ? gazetteerIndex.nameKeys(place) : null;
}
