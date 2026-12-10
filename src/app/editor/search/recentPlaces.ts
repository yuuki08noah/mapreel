import type { Place } from '../../../services/geocode';
import { placeKey } from './placeText';

const STORAGE_KEY = 'mapreel:recent-places';
export const RECENT_LIMIT = 8;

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
