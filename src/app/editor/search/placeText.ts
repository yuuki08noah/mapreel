import { getLanguage, messagesFor, type Language } from '../../../i18n';
import type { Place } from '../../../services/geocode';
import { searchMessages, type PlaceKind } from './messages';

/** Consonants and vowels an IME shows before they join into a syllable ("도ㅋ" on the way to "도쿄"). */
const TRAILING_JAMO = /[\u1100-\u11ff\u3130-\u318f]+$/;
const BEYOND_LATIN = /[^\u0000-\u024f]/;
const MIN_LATIN_QUERY_LENGTH = 2;

/** What the geocoding service is asked for the text in the field, or null when the text is not worth a request yet.
 *  A syllable still being composed is left out, so "도쿄ㅌ" keeps the results of "도쿄" instead of asking for nonsense. */
export function remoteQueryFor(text: string): string | null {
  const query = text.trim().replace(/\s+/g, ' ').replace(TRAILING_JAMO, '').trimEnd();
  if (query === '') return null;
  // One Hangul syllable or CJK character can be a whole place name (괌, 빈); one Latin letter cannot.
  if (!BEYOND_LATIN.test(query) && query.length < MIN_LATIN_QUERY_LENGTH) return null;
  return query;
}

/** Results for `shown` still say something about `current` when one text continues the other (typing on, or deleting back). */
export function isRelatedQuery(shown: string, current: string): boolean {
  const from = shown.toLowerCase();
  const to = current.toLowerCase();
  return from !== '' && (to.startsWith(from) || from.startsWith(to));
}

const PLACE_KINDS: Record<string, PlaceKind> = {
  city: 'city',
  town: 'city',
  municipality: 'city',
  village: 'village',
  hamlet: 'village',
  suburb: 'neighborhood',
  neighbourhood: 'neighborhood',
  quarter: 'neighborhood',
  borough: 'region',
  city_district: 'region',
  district: 'region',
  county: 'region',
  state: 'region',
  province: 'region',
  region: 'region',
  country: 'country',
  airport: 'airport',
  aerodrome: 'airport',
  terminal: 'airport',
  port: 'port',
  ferry_terminal: 'port',
  harbour: 'port',
  station: 'station',
  halt: 'station',
  island: 'island',
  islet: 'island',
  archipelago: 'island',
  peak: 'mountain',
  volcano: 'mountain',
  beach: 'beach',
  park: 'park',
  national_park: 'park',
  nature_reserve: 'park',
  garden: 'park',
  attraction: 'attraction',
  viewpoint: 'attraction',
  theme_park: 'attraction',
  museum: 'attraction',
  gallery: 'attraction',
  monument: 'attraction',
  memorial: 'attraction',
  castle: 'attraction',
  ruins: 'attraction',
  temple: 'attraction',
  place_of_worship: 'attraction',
  zoo: 'attraction',
  aquarium: 'attraction',
  tower: 'attraction',
  hotel: 'lodging',
  hostel: 'lodging',
  guest_house: 'lodging',
  motel: 'lodging',
  restaurant: 'restaurant',
  cafe: 'cafe',
};

/** Where the place is, without repeating its name: "Japan", "Alabama, United States", "Chiyoda, Japan". */
function placeContext(place: Place): string {
  for (const separator of [' · ', ', ']) {
    const lead = place.name + separator;
    if (place.label.startsWith(lead)) return place.label.slice(lead.length);
  }
  if (place.label !== '' && place.label !== place.name) return place.label;
  return place.countryName && place.countryName !== place.name ? place.countryName : '';
}

/** The grey line under a place name: "Japan · City", "South Korea · Airport". Empty when nothing beyond the name is known. */
export function placeSubtitle(place: Place, language: Language = getLanguage()): string {
  const context = placeContext(place);
  const placeKind = place.kind ? PLACE_KINDS[place.kind] : undefined;
  const kind = placeKind ? messagesFor(searchMessages, language).kinds[placeKind] : undefined;
  if (context === '') return kind ?? '';
  return kind ? `${context} · ${kind}` : context;
}

/** Stable identity of a place across result lists (React keys, recent-search deduplication). */
export function placeKey(place: Place): string {
  return `${place.lngLat[0].toFixed(4)},${place.lngLat[1].toFixed(4)}|${place.name}`;
}
