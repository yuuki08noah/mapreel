import { distanceMeters } from '../core/geo';
import type { LngLat } from '../core/types';
import { localPlaceNameKeys } from './gazetteer';
import { searchKey } from './gazetteer/normalize';
import { coordinateLabel, wrapLongitude } from './geometry';
import { fetchJson } from './http';
import { LruCache } from './lru';
import { createRateLimitedQueue } from './rateLimit';

export interface Place {
  name: string;
  /** "Paris, Île-de-France, France" from a geocoding service; "파리 · 프랑스" from the bundled index. */
  label: string;
  lngLat: LngLat;
  countryCode?: string;
  countryName?: string;
  /** 'city' | 'airport' | 'country' for bundled places; the OSM value ("castle", "town", "aerodrome") for remote ones. */
  kind?: string;
  /** City-level name ("서울특별시" for a place named "청운효자동"), when the provider reports one. */
  locality?: string;
  /** 'local' = bundled gazetteer (instant), 'remote' = geocoding service. */
  source?: 'local' | 'remote';
  /** Larger = more prominent, on one scale for both sources: about log10 of the population (country 7–9, big city 6–7.5, town 4.5,
   *  village 3.5, street 2.5, single spot 2). Exact for bundled places, estimated from the OSM type for remote ones. */
  importance?: number;
}

interface PhotonResponse {
  features: Array<{
    geometry: { coordinates: [number, number] };
    properties: {
      name?: string;
      street?: string;
      housenumber?: string;
      city?: string;
      county?: string;
      state?: string;
      country?: string;
      countrycode?: string;
      osm_value?: string;
      type?: string;
    };
  }>;
}

interface NominatimResult {
  lat: string;
  lon: string;
  name?: string;
  display_name?: string;
  type?: string;
  addresstype?: string;
  /** 4 country, 8 state, 12 county, 16 city, 18–20 town to suburb, 26 street, 30 single object. */
  place_rank?: number;
  /** 0–1, from how widely the place is linked to. */
  importance?: number;
  address?: Record<string, string | undefined>;
}

export interface SearchOptions {
  signal?: AbortSignal;
  /** Results near this point come first (Photon only). */
  near?: LngLat;
  /** Language of the results. Leave unset while typing: a language Photon does not answer in turns the search into one queued Nominatim lookup. */
  lang?: string;
  /** A Korean query asks two services; called with the best results of the first to answer while the other is still out.
   *  The final list begins with exactly these places, so a list already on screen only grows. */
  onPartial?: (places: Place[]) => void;
}

/** null: the service was not asked, or its request made way for a newer query. */
interface ServiceOutcome {
  places: Place[] | null;
  error?: unknown;
}

const PHOTON_URL = 'https://photon.komoot.io/api/';
const NOMINATIM_URL = 'https://nominatim.openstreetmap.org';
const RESULT_LIMIT = '8';
const HANGUL = /[\u1100-\u11ff\u3130-\u318f\uac00-\ud7af]/;
const HANGUL_SYLLABLES = /[\uac00-\ud7a3]/g;
/** Keys of a syllable still being composed ("경복ㄱ"): no service matches them, the words before them it does. */
const UNFINISHED_JAMO = /[\u1100-\u11ff\u3130-\u318f]+/g;
/** Photon's public index only answers in these (and in each place's own language, "default"). */
const PHOTON_LANGUAGE = /^(?:en|de|fr)$/;
const PHOTON_LOCAL_LANGUAGE = 'default';
/** OSM tag values that say nothing about what the place is. */
const VAGUE_KIND = /^(?:yes|administrative)$/;
/** A single syllable matches half the map; Nominatim's one request per second is kept for queries that can find something. */
const MINIMUM_NOMINATIM_SYLLABLES = 2;
/** How many results of each service open the merged list of a Korean query. */
const LEADING_RESULTS = 4;

/** `Place.importance` of an OSM place value or Photon result type. */
const KIND_IMPORTANCE: Record<string, number> = {
  country: 8,
  state: 6.5,
  province: 6.5,
  region: 6.5,
  county: 5.5,
  city: 6,
  town: 4.5,
  district: 4,
  borough: 4,
  suburb: 4,
  village: 3.5,
  locality: 3.5,
  hamlet: 3,
  street: 2.5,
  house: 2,
};
const UNKNOWN_IMPORTANCE = 3;
const METROPOLIS_IMPORTANCE = 6;
const VILLAGE_IMPORTANCE = 3.5;
const METROPOLIS_RADIUS_METERS = 25_000;
const TOWN_RADIUS_METERS = 10_000;
const SPOT_RADIUS_METERS = 200;

const searchCache = new LruCache<string, Place[]>(300);
const reverseCache = new LruCache<string, Omit<Place, 'lngLat'> | null>(500);
// Nominatim usage policy: at most one request per second, shared by search and reverse.
const runNominatimRequest = createRateLimitedQueue(1000);
/** Cancels the Nominatim request of the query typed last. */
let typedQuery: AbortController | null = null;

function joinDistinct(parts: Array<string | undefined>): string {
  const kept: string[] = [];
  for (const part of parts) {
    if (part && !kept.some((existing) => existing.toLowerCase() === part.toLowerCase())) kept.push(part);
  }
  return kept.join(', ');
}

/** How far apart two results of one name can lie and still be one place: a metropolis is pinned anywhere in its centre, a café in one spot. */
function sameNameRadius(place: Place): number {
  const importance = place.importance ?? UNKNOWN_IMPORTANCE;
  return importance >= METROPOLIS_IMPORTANCE ? METROPOLIS_RADIUS_METERS : importance >= VILLAGE_IMPORTANCE ? TOWN_RADIUS_METERS : SPOT_RADIUS_METERS;
}

/** Appends the places that are not already in `kept` under one of their names; `keptNameKeys` runs parallel to `kept`. */
function appendDistinct(kept: Place[], keptNameKeys: string[][], additions: Place[], limit: number): void {
  for (const candidate of additions) {
    if (kept.length >= limit) return;
    const nameKey = searchKey(candidate.name);
    const duplicate = kept.some((place, index) => {
      // A bundled country sits at its label point, far from where a service pins the same country.
      if (place.source === 'local' && place.kind === 'country') return candidate.kind === 'country' && candidate.countryCode === place.countryCode;
      if (!keptNameKeys[index].includes(nameKey)) return false;
      const radius = place.source === 'local' ? sameNameRadius(place) : Math.min(sameNameRadius(place), sameNameRadius(candidate));
      return distanceMeters(place.lngLat, candidate.lngLat) <= radius;
    });
    if (duplicate) continue;
    kept.push(candidate);
    keptNameKeys.push([nameKey]);
  }
}

/** Local results first, remote ones appended. A remote result is dropped when it repeats a place already listed:
 *  one of its names (Korean, English or an alias for bundled places) at about the same spot — within 10 km for a town,
 *  25 km for a metropolis, 200 m for a single spot — which also removes the copies services return of one city. */
export function mergePlaces(local: Place[], remote: Place[], limit = 10): Place[] {
  const merged = local.slice(0, limit);
  const nameKeys = merged.map((place) => localPlaceNameKeys(place) ?? [searchKey(place.name)]);
  appendDistinct(merged, nameKeys, remote, limit);
  return merged;
}

function describeNominatimResult(result: NominatimResult, lngLat: LngLat): Omit<Place, 'lngLat'> {
  const address = result.address ?? {};
  const locality = address.city ?? address.town ?? address.village ?? address.municipality ?? address.county;
  const name = result.name || result.display_name?.split(',')[0].trim() || locality || coordinateLabel(lngLat);
  return {
    name,
    label: joinDistinct([name, locality, address.state ?? address.province ?? address.region, address.country]),
    countryCode: address.country_code?.toUpperCase(),
    countryName: address.country,
    kind: result.type && !VAGUE_KIND.test(result.type) ? result.type : result.addresstype,
    locality,
  };
}

function estimateNominatimImportance(result: NominatimResult): number {
  const rank = result.place_rank;
  if (rank === undefined) return UNKNOWN_IMPORTANCE;
  if (rank <= 4) return KIND_IMPORTANCE.country;
  if (rank <= 8) return KIND_IMPORTANCE.state;
  if (rank <= 12) return KIND_IMPORTANCE.county;
  // Cities differ most: Nominatim's own 0–1 score (0.8 for Tokyo, 0.45 for a county seat) spreads them out.
  if (rank <= 16) return Math.min(Math.max(3 + 5.5 * (result.importance ?? 0.4), KIND_IMPORTANCE.town), 7.5);
  if (rank <= 18) return KIND_IMPORTANCE.town;
  if (rank <= 20) return KIND_IMPORTANCE.village;
  return rank <= 26 ? KIND_IMPORTANCE.street : KIND_IMPORTANCE.house;
}

async function searchPhoton(query: string, language: string, near: LngLat | null, signal?: AbortSignal): Promise<Place[]> {
  const cacheKey = `photon|${language}|${near ? near.join(',') : ''}|${query.toLowerCase()}`;
  const cached = searchCache.get(cacheKey);
  if (cached) return cached;
  const parameters = new URLSearchParams({ q: query, limit: RESULT_LIMIT, lang: language });
  if (near) {
    parameters.set('lat', String(near[1]));
    parameters.set('lon', String(near[0]));
  }
  const body = await fetchJson<PhotonResponse>(`${PHOTON_URL}?${parameters}`, signal);
  const found = body.features.map((feature): Place => {
    const properties = feature.properties;
    const lngLat: LngLat = [feature.geometry.coordinates[0], feature.geometry.coordinates[1]];
    const locality = properties.city ?? properties.county;
    const name =
      properties.name ||
      [properties.street, properties.housenumber].filter(Boolean).join(' ') ||
      locality ||
      coordinateLabel(lngLat);
    return {
      name,
      label: joinDistinct([name, locality, properties.state, properties.country]),
      lngLat,
      countryCode: properties.countrycode?.toUpperCase(),
      countryName: properties.country,
      kind: properties.osm_value && !VAGUE_KIND.test(properties.osm_value) ? properties.osm_value : properties.type,
      locality,
      source: 'remote',
      importance: KIND_IMPORTANCE[properties.osm_value ?? ''] ?? KIND_IMPORTANCE[properties.type ?? ''] ?? UNKNOWN_IMPORTANCE,
    };
  });
  // Photon lists the same place once per OSM object (node, way, relation).
  const places: Place[] = [];
  appendDistinct(places, [], found, Infinity);
  searchCache.set(cacheKey, places);
  return places;
}

async function searchNominatim(query: string, language: string, signal?: AbortSignal): Promise<Place[]> {
  const parameters = new URLSearchParams({
    format: 'jsonv2',
    'accept-language': language,
    addressdetails: '1',
    limit: RESULT_LIMIT,
    q: query,
  });
  const results = await fetchJson<NominatimResult[]>(`${NOMINATIM_URL}/search?${parameters}`, signal);
  const found = results.map((result): Place => {
    const lngLat: LngLat = [Number(result.lon), Number(result.lat)];
    return { ...describeNominatimResult(result, lngLat), lngLat, source: 'remote', importance: estimateNominatimImportance(result) };
  });
  const places: Place[] = [];
  appendDistinct(places, [], found, Infinity);
  searchCache.set(nominatimCacheKey(query, language), places);
  return places;
}

function nominatimCacheKey(query: string, language: string): string {
  return `nominatim|${language}|${query.toLowerCase()}`;
}

/** Nominatim for a query being typed: a newer query takes the place of an older one, whether that still waits for its
 *  second or is already on the wire, so the newest never queues behind stale ones. Resolves null for a query replaced this way. */
async function searchNominatimLatestOnly(query: string, language: string, signal?: AbortSignal): Promise<Place[] | null> {
  const cached = searchCache.get(nominatimCacheKey(query, language));
  if (cached) return cached;
  typedQuery?.abort();
  const replaced = new AbortController();
  typedQuery = replaced;
  const either = signal ? AbortSignal.any([signal, replaced.signal]) : replaced.signal;
  try {
    return await runNominatimRequest(() => searchNominatim(query, language, either), either);
  } catch (error) {
    if (replaced.signal.aborted && !signal?.aborted) return null;
    throw error;
  } finally {
    if (typedQuery === replaced) typedQuery = null;
  }
}

/** Photon finds Korean names by prefix but knows them only where they are the local name (경복궁, 제주);
 *  Nominatim knows the Korean names of places abroad (도쿄 타워) but needs whole words. Both are asked at once. */
async function searchKorean(query: string, near: LngLat | null, opts: SearchOptions): Promise<Place[]> {
  const photonLanguage = opts.lang ?? PHOTON_LOCAL_LANGUAGE;
  const nominatimLanguage = opts.lang ?? 'ko';
  const cacheKey = `korean|${photonLanguage}|${near ? near.join(',') : ''}|${query.toLowerCase()}`;
  const cached = searchCache.get(cacheKey);
  if (cached) return cached;

  const askNominatim = (query.match(HANGUL_SYLLABLES)?.length ?? 0) >= MINIMUM_NOMINATIM_SYLLABLES;
  let settledCount = 0;
  let leading: Place[] = [];
  const settle = async (pending: Promise<Place[] | null>): Promise<ServiceOutcome> => {
    const outcome: ServiceOutcome = await pending.then(
      (places) => ({ places }),
      (error: unknown) => ({ places: null, error }),
    );
    if (leading.length === 0 && outcome.places && outcome.places.length > 0) {
      leading = outcome.places;
      if (settledCount === 0 && !opts.signal?.aborted) opts.onPartial?.(leading.slice(0, LEADING_RESULTS));
    }
    settledCount++;
    return outcome;
  };
  const [photon, nominatim] = await Promise.all([
    settle(searchPhoton(query, photonLanguage, near, opts.signal)),
    settle(askNominatim ? searchNominatimLatestOnly(query, nominatimLanguage, opts.signal) : Promise.resolve(null)),
  ]);
  opts.signal?.throwIfAborted();
  // One service down still leaves the other's answer; with nothing to show, the failure is the result.
  if (!photon.places && !nominatim.places) throw photon.error ?? nominatim.error;

  const following = (leading === photon.places ? nominatim.places : photon.places) ?? [];
  const places: Place[] = [];
  appendDistinct(places, [], [...leading.slice(0, LEADING_RESULTS), ...following.slice(0, LEADING_RESULTS), ...leading.slice(LEADING_RESULTS), ...following.slice(LEADING_RESULTS)], Infinity);
  const complete = photon.places !== null && (!askNominatim || nominatim.places !== null);
  if (complete) searchCache.set(cacheKey, places);
  return places;
}

/** Remote search behind the bundled index (`searchLocalPlaces`): Photon for Latin text, Photon and Nominatim together for Korean.
 *  While typing, a Korean query that a newer one overtakes skips Nominatim instead of queueing for it, and jamo of an unfinished
 *  syllable are left out ("경복ㄱ" searches "경복"). Rejects on abort and when no service answered.
 *  Results are shared with the cache: treat them as immutable. */
export async function searchPlaces(q: string, opts: SearchOptions = {}): Promise<Place[]> {
  opts.signal?.throwIfAborted();
  const typed = q.trim().replace(/\s+/g, ' ');
  const korean = HANGUL.test(typed);
  const query = korean ? typed.replace(UNFINISHED_JAMO, ' ').trim().replace(/\s+/g, ' ') : typed;
  if (query === '') return [];

  if (opts.lang !== undefined && !PHOTON_LANGUAGE.test(opts.lang)) {
    const language = opts.lang;
    return searchCache.get(nominatimCacheKey(query, language)) ?? runNominatimRequest(() => searchNominatim(query, language, opts.signal), opts.signal);
  }
  // One decimal (~10 km) keeps the cache key stable while the map moves a little.
  const near: LngLat | null = opts.near ? [Math.round(wrapLongitude(opts.near[0]) * 10) / 10, Math.round(opts.near[1] * 10) / 10] : null;
  return korean ? searchKorean(query, near, opts) : searchPhoton(query, opts.lang ?? 'en', near, opts.signal);
}

/** What is at this coordinate (Nominatim, city-level detail). The returned `lngLat` is the queried coordinate,
 *  not the centre of the named place. Resolves null when nothing is there (open sea); rejects on abort and network/HTTP failure. */
export async function reverseGeocode(lngLat: LngLat, opts: { signal?: AbortSignal; lang?: string } = {}): Promise<Place | null> {
  opts.signal?.throwIfAborted();
  const queried: LngLat = [wrapLongitude(lngLat[0]), lngLat[1]];
  const language = opts.lang ?? 'ko';
  const cacheKey = `${language}|${queried[0].toFixed(4)},${queried[1].toFixed(4)}`;
  let found = reverseCache.get(cacheKey);
  if (found === undefined) {
    const parameters = new URLSearchParams({
      format: 'jsonv2',
      lat: queried[1].toFixed(5),
      lon: queried[0].toFixed(5),
      zoom: '10',
      'accept-language': language,
      addressdetails: '1',
    });
    const result = await runNominatimRequest(
      () => fetchJson<NominatimResult & { error?: string }>(`${NOMINATIM_URL}/reverse?${parameters}`, opts.signal),
      opts.signal,
    );
    found = result.error ? null : describeNominatimResult(result, queried);
    reverseCache.set(cacheKey, found);
  }
  return found && { ...found, lngLat: queried };
}
