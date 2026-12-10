import type { Place } from '../../../services/geocode';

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

const KIND_LABELS: Record<string, string> = {
  city: '도시',
  town: '도시',
  municipality: '도시',
  village: '마을',
  hamlet: '마을',
  suburb: '동네',
  neighbourhood: '동네',
  quarter: '동네',
  borough: '지역',
  city_district: '지역',
  district: '지역',
  county: '지역',
  state: '지역',
  province: '지역',
  region: '지역',
  country: '나라',
  airport: '공항',
  aerodrome: '공항',
  terminal: '공항',
  station: '역',
  halt: '역',
  island: '섬',
  islet: '섬',
  archipelago: '섬',
  peak: '산',
  volcano: '산',
  beach: '해변',
  park: '공원',
  national_park: '공원',
  nature_reserve: '공원',
  garden: '공원',
  attraction: '명소',
  viewpoint: '명소',
  theme_park: '명소',
  museum: '명소',
  gallery: '명소',
  monument: '명소',
  memorial: '명소',
  castle: '명소',
  ruins: '명소',
  temple: '명소',
  place_of_worship: '명소',
  zoo: '명소',
  aquarium: '명소',
  tower: '명소',
  hotel: '숙소',
  hostel: '숙소',
  guest_house: '숙소',
  motel: '숙소',
  restaurant: '식당',
  cafe: '카페',
};

/** Where the place is, without repeating its name: "일본", "Alabama, 미국", "지요다구, 일본". */
function placeContext(place: Place): string {
  for (const separator of [' · ', ', ']) {
    const lead = place.name + separator;
    if (place.label.startsWith(lead)) return place.label.slice(lead.length);
  }
  if (place.label !== '' && place.label !== place.name) return place.label;
  return place.countryName && place.countryName !== place.name ? place.countryName : '';
}

/** The grey line under a place name: "일본 · 도시", "대한민국 · 공항". Empty when nothing beyond the name is known. */
export function placeSubtitle(place: Place): string {
  const context = placeContext(place);
  const kind = place.kind ? KIND_LABELS[place.kind] : undefined;
  if (context === '') return kind ?? '';
  return kind ? `${context} · ${kind}` : context;
}

/** Stable identity of a place across result lists (React keys, recent-search deduplication). */
export function placeKey(place: Place): string {
  return `${place.lngLat[0].toFixed(4)},${place.lngLat[1].toFixed(4)}|${place.name}`;
}
