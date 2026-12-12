import type { LngLat, TravelMode } from '../core/types';
import { distanceMeters } from '../core/geo';
import { flightPath } from './airroute';
import { continuousLongitude, greatCirclePath, makeLongitudesContinuous, simplifyPath, straightPath, wrapLongitude } from './geometry';
import { LruCache } from './lru';
import { routeRail } from './railroute';
import { createConcurrentQueue } from './rateLimit';
import { routeSea } from './searoute';

export { travelDistanceMeters } from '../core/geo';

/** Stored on every leg routeLeg routes; a leg with an older version (or none) was routed by a build that drew boats
 *  on the great circle, trains on roads and flights through closed airspace. */
export const ROUTE_VERSION = 2;

type RoutingProfile = 'car' | 'bike' | 'foot';

interface OsrmRouteResponse {
  code: string;
  routes?: Array<{ geometry: { coordinates: LngLat[] } }>;
}

interface ValhallaRouteResponse {
  trip?: { status: number; legs?: Array<{ shape: string }> };
}

interface RoutingProvider {
  id: string;
  url: string;
  format: 'osrm' | 'valhalla';
}

const ROUTED_MAXIMUM_POINTS = 3000;
const TRAIN_ROUTED_MAXIMUM_METERS = 1_500_000;
const ENDPOINT_TOLERANCE_DEGREES = 1e-6;
const REQUEST_TIMEOUT_MS = 7000;
const PROVIDER_COOLDOWN_MS = 60_000;

const routeCache = new LruCache<string, LngLat[]>(200);
const providerUnavailableUntil = new Map<string, number>();
const runRouteRequest = createConcurrentQueue(3);

function routingProfile(from: LngLat, to: LngLat, mode: TravelMode): RoutingProfile | null {
  switch (mode) {
    case 'drive':
    case 'bus':
      return 'car';
    case 'bike':
      return 'bike';
    case 'walk':
      return 'foot';
    case 'train':
      return distanceMeters(from, to) < TRAIN_ROUTED_MAXIMUM_METERS ? 'car' : null;
    default:
      return null;
  }
}

function routingProviders(profile: RoutingProfile, from: LngLat, to: LngLat): RoutingProvider[] {
  const coordinates =
    `${wrapLongitude(from[0]).toFixed(6)},${from[1].toFixed(6)};` +
    `${wrapLongitude(to[0]).toFixed(6)},${to[1].toFixed(6)}`;
  const routePath = `/route/v1/driving/${coordinates}?overview=full&geometries=geojson`;
  const providers: RoutingProvider[] = [{
    id: `fossgis-${profile}`,
    url: `https://routing.openstreetmap.de/routed-${profile}${routePath}`,
    format: 'osrm',
  }];
  if (profile === 'car') {
    providers.push({ id: 'osrm', url: `https://router.project-osrm.org${routePath}`, format: 'osrm' });
  }
  const costing = { car: 'auto', bike: 'bicycle', foot: 'pedestrian' }[profile];
  const request = JSON.stringify({
    locations: [{ lon: wrapLongitude(from[0]), lat: from[1] }, { lon: wrapLongitude(to[0]), lat: to[1] }],
    costing,
  });
  providers.push({
    id: 'valhalla',
    url: `https://valhalla1.openstreetmap.de/route?json=${encodeURIComponent(request)}`,
    format: 'valhalla',
  });
  return providers;
}

function decodePolyline6(shape: string): LngLat[] {
  let cursor = 0;
  let latitude = 0;
  let longitude = 0;
  const path: LngLat[] = [];
  function decodeDelta(): number {
    let value = 0;
    let shift = 0;
    while (cursor < shape.length) {
      const chunk = shape.charCodeAt(cursor++) - 63;
      if (chunk < 0 || chunk > 63 || shift > 30) throw new Error('Invalid route shape');
      value |= (chunk & 31) << shift;
      if (chunk < 32) return value & 1 ? ~(value >>> 1) : value >>> 1;
      shift += 5;
    }
    throw new Error('Incomplete route shape');
  }
  while (cursor < shape.length) {
    latitude += decodeDelta();
    longitude += decodeDelta();
    path.push([longitude / 1e6, latitude / 1e6]);
  }
  return path;
}

async function fetchRoute(provider: RoutingProvider, signal?: AbortSignal): Promise<LngLat[]> {
  const controller = new AbortController();
  const onAbort = (): void => controller.abort(signal?.reason);
  signal?.addEventListener('abort', onAbort, { once: true });
  const timeout = setTimeout(() => {
    providerUnavailableUntil.set(provider.id, Date.now() + PROVIDER_COOLDOWN_MS);
    controller.abort(new DOMException('Routing request timed out', 'TimeoutError'));
  }, REQUEST_TIMEOUT_MS);
  try {
    signal?.throwIfAborted();
    const response = await fetch(provider.url, { signal: controller.signal });
    if (!response.ok) {
      if (response.status === 429 || response.status >= 500) {
        providerUnavailableUntil.set(provider.id, Date.now() + PROVIDER_COOLDOWN_MS);
      }
      throw new Error(`Routing HTTP ${response.status}`);
    }
    let routed: LngLat[] | undefined;
    if (provider.format === 'valhalla') {
      const body = await response.json() as ValhallaRouteResponse;
      const shape = body.trip?.legs?.[0]?.shape;
      if (body.trip?.status === 0 && shape) routed = decodePolyline6(shape);
    } else {
      const body = await response.json() as OsrmRouteResponse;
      if (body.code === 'Ok') routed = body.routes?.[0]?.geometry.coordinates;
    }
    if (!routed || routed.length < 2) throw new Error('No route found');
    return routed;
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', onAbort);
  }
}

function prepareRoutedPath(routed: LngLat[], from: LngLat, to: LngLat): LngLat[] {
  // Two points are held back for the exact stop positions added below.
  const path = simplifyPath(makeLongitudesContinuous(routed, from[0]), ROUTED_MAXIMUM_POINTS - 2);
  // OSRM snaps to the road network; the leg still has to start and end exactly at the stops.
  const first = path[0];
  if (Math.abs(first[0] - from[0]) > ENDPOINT_TOLERANCE_DEGREES || Math.abs(first[1] - from[1]) > ENDPOINT_TOLERANCE_DEGREES) {
    path.unshift([from[0], from[1]]);
  }
  const last = path[path.length - 1];
  const endLongitude = continuousLongitude(to[0], last[0]);
  if (Math.abs(last[0] - endLongitude) > ENDPOINT_TOLERANCE_DEGREES || Math.abs(last[1] - to[1]) > ENDPOINT_TOLERANCE_DEGREES) {
    path.push([endLongitude, to[1]]);
  }
  return path;
}

/** A boat follows the sea lanes; without them (the network did not load, or joins neither end) it crosses on the great circle. */
async function routeBoat(from: LngLat, to: LngLat, signal?: AbortSignal): Promise<{ geometry: LngLat[]; fallback: boolean }> {
  try {
    const geometry = await routeSea(from, to);
    signal?.throwIfAborted();
    if (geometry) return { geometry, fallback: false };
  } catch {
    signal?.throwIfAborted();
  }
  return { geometry: directPath(from, to, 'sea'), fallback: true };
}

/** Routed geometries are shared with the cache: treat them as immutable. */
export async function routeLeg(from: LngLat, to: LngLat, mode: TravelMode, signal?: AbortSignal): Promise<{ geometry: LngLat[]; fallback: boolean }> {
  signal?.throwIfAborted();
  if (mode === 'sea') return routeBoat(from, to, signal);
  if (mode === 'train') {
    const railway = await routeRail(from, to, signal);
    if (railway) return { geometry: railway, fallback: false };
  }
  const profile = routingProfile(from, to, mode);
  if (!profile) return { geometry: directPath(from, to, mode), fallback: false };

  const cacheKey = `${profile}|${from[0].toFixed(5)},${from[1].toFixed(5)}|${to[0].toFixed(5)},${to[1].toFixed(5)}`;
  const cached = routeCache.get(cacheKey);
  if (cached) return { geometry: cached, fallback: false };

  return runRouteRequest(async () => {
    for (const provider of routingProviders(profile, from, to)) {
      signal?.throwIfAborted();
      if ((providerUnavailableUntil.get(provider.id) ?? 0) > Date.now()) continue;
      try {
        const routed = await fetchRoute(provider, signal);
        signal?.throwIfAborted();
        const geometry = prepareRoutedPath(routed, from, to);
        routeCache.set(cacheKey, geometry);
        return { geometry, fallback: false };
      } catch {
        signal?.throwIfAborted();
      }
    }
    return { geometry: directPath(from, to, mode), fallback: true };
  }, signal);
}

/** The path drawn without routing: flights on their arc round closed airspace, boats on the great circle, the rest straight on the map. */
export function directPath(from: LngLat, to: LngLat, mode: TravelMode): LngLat[] {
  if (mode === 'flight') return flightPath(from, to);
  return mode === 'sea' ? greatCirclePath(from, to) : straightPath(from, to);
}

