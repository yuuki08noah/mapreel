// OWNER: services agent.
import type { LngLat } from '../core/types';
import { coordinateLabel, wrapLongitude } from './geometry';
import { fetchJson } from './http';
import { LruCache } from './lru';
import { createRateLimitedQueue } from './rateLimit';

export interface Place {
  name: string;
  /** "Paris, Île-de-France, France" */
  label: string;
  lngLat: LngLat;
  countryCode?: string;
  countryName?: string;
  kind?: string;
  /** City-level name ("서울특별시" for a place named "청운효자동"), when the provider reports one. */
  locality?: string;
  /** 'local' = bundled gazetteer (instant), 'remote' = geocoding service. */
  source?: 'local' | 'remote';
  /** Larger = more prominent (population-derived for local places); used for ranking and default zoom. */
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
  address?: Record<string, string | undefined>;
}

const PHOTON_URL = 'https://photon.komoot.io/api/';
const NOMINATIM_URL = 'https://nominatim.openstreetmap.org';
const RESULT_LIMIT = '8';
const HANGUL = /[\u1100-\u11ff\u3130-\u318f\uac00-\ud7af]/;
/** Photon's public index only knows these; any other language goes to Nominatim. */
const PHOTON_LANGUAGE = /^(?:en|de|fr)$/;
/** OSM tag values that say nothing about what the place is. */
const VAGUE_KIND = /^(?:yes|administrative)$/;

const searchCache = new LruCache<string, Place[]>(200);
const reverseCache = new LruCache<string, Omit<Place, 'lngLat'> | null>(500);
// Nominatim usage policy: at most one request per second, shared by search and reverse.
const runNominatimRequest = createRateLimitedQueue(1000);

function joinDistinct(parts: Array<string | undefined>): string {
  const kept: string[] = [];
  for (const part of parts) {
    if (part && !kept.some((existing) => existing.toLowerCase() === part.toLowerCase())) kept.push(part);
  }
  return kept.join(', ');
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

async function searchPhoton(query: string, language: string, near: LngLat | null, signal?: AbortSignal): Promise<Place[]> {
  const parameters = new URLSearchParams({ q: query, limit: RESULT_LIMIT, lang: language });
  if (near) {
    parameters.set('lat', String(near[1]));
    parameters.set('lon', String(near[0]));
  }
  const body = await fetchJson<PhotonResponse>(`${PHOTON_URL}?${parameters}`, signal);
  const places: Place[] = [];
  const seen = new Set<string>();
  for (const feature of body.features) {
    const properties = feature.properties;
    const lngLat: LngLat = [feature.geometry.coordinates[0], feature.geometry.coordinates[1]];
    const locality = properties.city ?? properties.county;
    const name =
      properties.name ||
      [properties.street, properties.housenumber].filter(Boolean).join(' ') ||
      locality ||
      coordinateLabel(lngLat);
    const label = joinDistinct([name, locality, properties.state, properties.country]);
    // Photon lists the same place once per OSM object (node, way, relation).
    const duplicateKey = `${label}|${lngLat[0].toFixed(2)},${lngLat[1].toFixed(2)}`;
    if (seen.has(duplicateKey)) continue;
    seen.add(duplicateKey);
    places.push({
      name,
      label,
      lngLat,
      countryCode: properties.countrycode?.toUpperCase(),
      countryName: properties.country,
      kind: properties.osm_value && !VAGUE_KIND.test(properties.osm_value) ? properties.osm_value : properties.type,
      locality,
    });
  }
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
  return results.map((result) => {
    const lngLat: LngLat = [Number(result.lon), Number(result.lat)];
    return { ...describeNominatimResult(result, lngLat), lngLat };
  });
}

/** Photon by default; Nominatim when the query is Korean or a language Photon does not index is requested.
 *  Rejects on abort and on network/HTTP failure. Results are shared with the cache: treat them as immutable. */
export async function searchPlaces(q: string, opts: { signal?: AbortSignal; near?: LngLat; lang?: string } = {}): Promise<Place[]> {
  opts.signal?.throwIfAborted();
  const query = q.trim().replace(/\s+/g, ' ');
  if (query === '') return [];

  const useNominatim = HANGUL.test(query) || (opts.lang !== undefined && !PHOTON_LANGUAGE.test(opts.lang));
  const language = useNominatim ? (opts.lang ?? 'ko') : (opts.lang ?? 'en');
  // Only Photon takes a location bias; one decimal (~10 km) keeps the cache key stable while the map moves a little.
  const near: LngLat | null =
    !useNominatim && opts.near ? [Math.round(wrapLongitude(opts.near[0]) * 10) / 10, Math.round(opts.near[1] * 10) / 10] : null;
  const cacheKey = `${useNominatim ? 'nominatim' : 'photon'}|${language}|${near ? near.join(',') : ''}|${query.toLowerCase()}`;
  const cached = searchCache.get(cacheKey);
  if (cached) return cached;

  const places = useNominatim
    ? await runNominatimRequest(() => searchNominatim(query, language, opts.signal), opts.signal)
    : await searchPhoton(query, language, near, opts.signal);
  searchCache.set(cacheKey, places);
  return places;
}

/** What is at this coordinate (Nominatim, city-level detail). The returned `lngLat` is the queried coordinate,
 *  not the centre of the named place. Resolves null when nothing is there (open sea); rejects on abort and network/HTTP failure. */
/** Local results first, remote ones appended; drops remote duplicates of a local place (same place within a few km and a matching name). */
export function mergePlaces(_local: Place[], _remote: Place[], _limit = 10): Place[] {
  throw new Error('not implemented');
}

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
