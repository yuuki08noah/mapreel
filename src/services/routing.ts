// OWNER: services agent.
import type { LngLat, TravelMode } from '../core/types';
import { distanceMeters } from '../core/geo';
import { continuousLongitude, greatCirclePath, makeLongitudesContinuous, simplifyPath, straightPath, wrapLongitude } from './geometry';
import { fetchJson } from './http';
import { LruCache } from './lru';
import { createRateLimitedQueue } from './rateLimit';

type RoutingProfile = 'car' | 'bike' | 'foot';

interface OsrmRouteResponse {
  code: string;
  routes?: Array<{ geometry: { coordinates: LngLat[] } }>;
}

const ROUTED_MAXIMUM_POINTS = 3000;
/** Beyond this a road route stops resembling a rail corridor (and gets slow to compute). */
const TRAIN_ROUTED_MAXIMUM_METERS = 1_500_000;
const ENDPOINT_TOLERANCE_DEGREES = 1e-6;

const routeCache = new LruCache<string, LngLat[]>(200);
// FOSSGIS routing server policy: at most one request per second.
const runRouteRequest = createRateLimitedQueue(1000);

function routingProfile(from: LngLat, to: LngLat, mode: TravelMode): RoutingProfile | null {
  switch (mode) {
    case 'drive':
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

async function fetchRoute(profile: RoutingProfile, from: LngLat, to: LngLat, signal?: AbortSignal): Promise<LngLat[]> {
  const coordinates =
    `${wrapLongitude(from[0]).toFixed(6)},${from[1].toFixed(6)};` +
    `${wrapLongitude(to[0]).toFixed(6)},${to[1].toFixed(6)}`;
  const body = await fetchJson<OsrmRouteResponse>(
    `https://routing.openstreetmap.de/routed-${profile}/route/v1/driving/${coordinates}?overview=full&geometries=geojson`,
    signal,
  );
  const routed = body.routes?.[0]?.geometry.coordinates;
  if (body.code !== 'Ok' || !routed || routed.length < 2) throw new Error(`routing failed: ${body.code}`);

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

/** Path from `from` to `to` including both endpoints. Never rejects for routing failure:
 *  falls back to a densified straight/great-circle line and reports `fallback: true`. Rejects only on abort.
 *  Routed geometries are shared with the cache: treat them as immutable. */
export async function routeLeg(from: LngLat, to: LngLat, mode: TravelMode, signal?: AbortSignal): Promise<{ geometry: LngLat[]; fallback: boolean }> {
  signal?.throwIfAborted();
  const profile = routingProfile(from, to, mode);
  if (!profile) return { geometry: directPath(from, to, mode), fallback: false };

  const cacheKey = `${profile}|${from[0].toFixed(5)},${from[1].toFixed(5)}|${to[0].toFixed(5)},${to[1].toFixed(5)}`;
  const cached = routeCache.get(cacheKey);
  if (cached) return { geometry: cached, fallback: false };

  try {
    const geometry = await runRouteRequest(() => fetchRoute(profile, from, to, signal), signal);
    routeCache.set(cacheKey, geometry);
    return { geometry, fallback: false };
  } catch (error) {
    if (signal?.aborted) throw error;
    return { geometry: directPath(from, to, mode), fallback: true };
  }
}

/** Great-circle (flight/sea) or straight densified path, no network. */
export function directPath(from: LngLat, to: LngLat, mode: TravelMode): LngLat[] {
  return mode === 'flight' || mode === 'sea' ? greatCirclePath(from, to) : straightPath(from, to);
}
