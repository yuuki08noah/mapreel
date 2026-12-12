import type { LngLat } from '../core/types';
import { LocalizedError } from '../i18n';
import { coordinateLabel } from './geometry';

export interface LinkedPlace {
  /** A display name when `lngLat` is known; otherwise the full text to geocode. */
  name: string;
  lngLat: LngLat | null;
}

const SHORT_LINK_HOST = /^(?:maps\.app\.goo\.gl|goo\.gl|g\.co|g\.page)$/;
const GOOGLE_HOST = /(?:^|\.)google\.[a-z]{2,3}(?:\.[a-z]{2})?$/;
/** "37.55,126.97", "loc:37.55,126.97", "37.55,126.97 (Label)" — Google writes latitude first. */
const COORDINATE_TEXT = /^(?:loc:)?\s*(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)(?:\s*\((.+)\))?$/;
/** A directions waypoint Google has resolved: `!1d<lng>!2d<lat>`. The camera block reuses 1d/2d but continues with 3d. */
const WAYPOINT_COORDINATES = /!1d(-?\d+(?:\.\d+)?)!2d(-?\d+(?:\.\d+)?)(?!!3d)/g;
/** The pin of a place page: `!3d<lat>!4d<lng>`. */
const PLACE_COORDINATES = /!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/;

function validLngLat(longitude: number, latitude: number): LngLat | null {
  return Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180 ? [longitude, latitude] : null;
}

function placeFromText(text: string): LinkedPlace {
  const match = COORDINATE_TEXT.exec(text);
  const lngLat = match && validLngLat(Number(match[2]), Number(match[1]));
  if (lngLat) return { name: match?.[3]?.trim() || coordinateLabel(lngLat), lngLat };
  return { name: text, lngLat: null };
}

/** "Seoul Station, 405 Hangang-daero, Jung District, Seoul" reads as a stop name only up to the first comma. */
function displayName(text: string): string {
  return text.split(',')[0].trim() || text;
}

function decodePathText(segment: string): string {
  const spaced = segment.replace(/\+/g, ' ');
  try {
    return decodeURIComponent(spaced).trim();
  } catch {
    return spaced.trim();
  }
}

/** Decoded, non-empty path segments after `/<section>/`, up to the `@viewport` or `data=` segment. */
function pathTexts(segments: string[], section: string): string[] | null {
  const sectionIndex = segments.indexOf(section);
  if (sectionIndex < 0) return null;
  const texts: string[] = [];
  for (let index = sectionIndex + 1; index < segments.length; index++) {
    const segment = segments[index];
    if (segment.startsWith('@') || segment.startsWith('data=')) break;
    const text = decodePathText(segment);
    if (text) texts.push(text);
  }
  return texts;
}

function nonEmptyTexts(values: Array<string | null | undefined>): string[] {
  const texts: string[] = [];
  for (const value of values) {
    const text = value?.trim();
    if (text) texts.push(text);
  }
  return texts;
}

/** Extracts the places of a full Google Maps URL (directions, place page, search, coordinates, legacy query forms).
 *  Throws a LocalizedError for short links, non-Google links and links without a place. */
export function parseGoogleMapsLink(link: string): LinkedPlace[] {
  const trimmed = link.trim();
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
  } catch {
    throw new LocalizedError({
      en: 'Couldn’t read this link. Paste the Google Maps address exactly as it is.',
      ko: '링크를 읽을 수 없습니다. Google 지도 주소를 그대로 붙여넣으세요.',
    });
  }
  const host = url.hostname.toLowerCase();
  if (SHORT_LINK_HOST.test(host)) {
    throw new LocalizedError({
      en: 'Short links can’t be read. Open the link in your browser, then copy the full address from the address bar and paste it here.',
      ko: '단축 링크는 읽을 수 없습니다. 링크를 브라우저에서 연 다음 주소창의 전체 주소를 복사해 붙여넣으세요.',
    });
  }
  if (!GOOGLE_HOST.test(host)) throw new LocalizedError({ en: 'This isn’t a Google Maps link.', ko: 'Google 지도 링크가 아닙니다.' });

  const segments = url.pathname.split('/');
  const query = url.searchParams;
  const data = segments.find((segment) => segment.startsWith('data='))?.slice(5) ?? query.get('data') ?? '';

  let directionTexts = pathTexts(segments, 'dir') ?? [];
  if (directionTexts.length === 0) {
    directionTexts =
      query.has('saddr') || query.has('daddr')
        ? nonEmptyTexts([query.get('saddr'), ...(query.get('daddr')?.split(/\s+to:\s*/) ?? [])])
        : nonEmptyTexts([query.get('origin'), ...(query.get('waypoints')?.split('|') ?? []), query.get('destination')]);
  }
  if (directionTexts.length > 0) {
    const places = directionTexts.map(placeFromText);
    const resolved = [...data.matchAll(WAYPOINT_COORDINATES)];
    // One coordinate pair per waypoint, in order; any other count cannot be matched to waypoints safely.
    if (resolved.length === places.length) {
      places.forEach((place, index) => {
        if (place.lngLat) return;
        place.lngLat = validLngLat(Number(resolved[index][1]), Number(resolved[index][2]));
        if (place.lngLat) place.name = displayName(place.name);
      });
    }
    return places;
  }

  const viewportMatch = /^@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/.exec(segments.find((segment) => segment.startsWith('@')) ?? '');
  const viewportCentre = viewportMatch && validLngLat(Number(viewportMatch[2]), Number(viewportMatch[1]));

  const placeText = pathTexts(segments, 'place')?.[0];
  if (placeText) {
    const place = placeFromText(placeText);
    if (place.lngLat) return [place];
    const pin = PLACE_COORDINATES.exec(data);
    const lngLat = (pin && validLngLat(Number(pin[2]), Number(pin[1]))) ?? viewportCentre;
    return [lngLat ? { name: displayName(place.name), lngLat } : place];
  }

  // A search has no location of its own: the viewport only says where the user happened to be looking.
  const searchText = pathTexts(segments, 'search')?.[0] ?? nonEmptyTexts([query.get('query'), query.get('q')])[0];
  if (searchText) return [placeFromText(searchText)];

  const centreText = nonEmptyTexts([query.get('ll'), query.get('center')])[0];
  const centre = centreText ? placeFromText(centreText) : null;
  if (centre?.lngLat) return [centre];
  if (viewportCentre) return [{ name: coordinateLabel(viewportCentre), lngLat: viewportCentre }];

  throw new LocalizedError({ en: 'Couldn’t find a place in this link.', ko: '링크에서 장소를 찾지 못했습니다.' });
}
