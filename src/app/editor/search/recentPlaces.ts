import { distanceMeters } from '../../../core/geo';
import type { Language } from '../../../i18n';
import { searchLocalPlaces } from '../../../services/gazetteer';
import type { Place } from '../../../services/geocode';
import { placeKey } from './placeText';

const STORAGE_KEY = 'mapreel:recent-places';
export const RECENT_LIMIT = 8;
/** An offline match for a recent place's name this close to it is the same place, only named in another language. */
const SAME_PLACE_METERS = 10_000;

function isPlace(value: unknown): value is Place {
  if (typeof value !== 'object' || value === null) return false;
  const { name, label, lngLat } = value as Partial<Place>;
  return typeof name === 'string' && name !== '' && typeof label === 'string' && Array.isArray(lngLat) && lngLat.length === 2 && lngLat.every(Number.isFinite);
}

/** The stored list, newest first. Anything that is not a place (older format, edited by hand) is left out. */
export function parseRecentPlaces(stored: string | null): Place[] {
  if (!stored) return [];
  try {
    const parsed: unknown = JSON.parse(stored);
    return Array.isArray(parsed) ? parsed.filter(isPlace).slice(0, RECENT_LIMIT) : [];
  } catch {
    return [];
  }
}

/** `place` moved to the front; an earlier entry for the same place is dropped. */
export function withRecentPlace(recents: readonly Place[], place: Place): Place[] {
  const key = placeKey(place);
  const { name, label, lngLat, countryCode, countryName, kind } = place;
  return [{ name, label, lngLat, countryCode, countryName, kind }, ...recents.filter((recent) => placeKey(recent) !== key)].slice(0, RECENT_LIMIT);
}

/** `place` named in `language` when the offline index knows it; a place only the geocoding service found keeps its stored name.
 *  It keeps its own position, so picking it again (or the same suggestion) still counts as the same recent place. */
export function recentPlaceIn(place: Place, language: Language): Place {
  const [match] = searchLocalPlaces(place.name, 1, language);
  if (!match || match.name === place.name || distanceMeters(match.lngLat, place.lngLat) > SAME_PLACE_METERS) return place;
  return { ...place, name: match.name, label: match.label, countryName: match.countryName };
}

export function readRecentPlaces(): Place[] {
  try {
    return parseRecentPlaces(window.localStorage.getItem(STORAGE_KEY));
  } catch {
    // Storage is blocked (private mode, embedded browser): search works without a history.
    return [];
  }
}

export function storeRecentPlaces(recents: readonly Place[]): void {
  try {
    if (recents.length === 0) window.localStorage.removeItem(STORAGE_KEY);
    else window.localStorage.setItem(STORAGE_KEY, JSON.stringify(recents));
  } catch {
    // Same as reading: the list simply lasts for this visit only.
  }
}
