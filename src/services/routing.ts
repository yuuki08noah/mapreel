import type { LngLat, TravelMode } from '../core/types';
import { normalizeLongitude, pathLengthMeters } from '../core/geo';
import { flightPath, flightPathThrough } from './airroute';
import {
  continuousLongitude, greatCirclePath, joinSections, makeLongitudesContinuous, simplifyPath, straightPath, wrapLongitude,
} from './geometry';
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
  routes?: Array<{ geometry: { coordinates: LngLat[] }; legs?: Array<{ steps?: Array<{ mode: string }> }> }>;
}

interface ValhallaRouteResponse {
  trip?: { status: number; legs?: Array<{ shape: string; maneuvers?: Array<{ type: number }> }> };
}

interface RoutingProvider {
  id: string;
  url: string;
  format: 'osrm' | 'valhalla';
  /** A route that takes a ferry counts as no route. */
  noFerries: boolean;
}

const ROUTED_MAXIMUM_POINTS = 3000;
/** Valhalla's maneuver type for boarding a ferry. */
const VALHALLA_FERRY_ENTER = 28;
const TRAIN_ROUTED_MAXIMUM_METERS = 1_500_000;
const ENDPOINT_TOLERANCE_DEGREES = 1e-6;
const REQUEST_TIMEOUT_MS = 7000;
const PROVIDER_COOLDOWN_MS = 60_000;

const routeCache = new LruCache<string, LngLat[]>(200);
const providerUnavailableUntil = new Map<string, number>();
const runRouteRequest = createConcurrentQueue(3);

/** The stops with the user's via points between them (longitudes wrapped), leaving out a point that repeats the one before. */
function routeWaypoints(from: LngLat, via: readonly LngLat[] | undefined, to: LngLat): LngLat[] {
  if (!via?.length) return [from, to];
  const waypoints: LngLat[] = [from];
  const samePlace = (a: LngLat, b: LngLat): boolean =>
    Math.abs(normalizeLongitude(a[0] - b[0])) <= ENDPOINT_TOLERANCE_DEGREES && Math.abs(a[1] - b[1]) <= ENDPOINT_TOLERANCE_DEGREES;
  for (const point of via) {
    if (!samePlace(point, waypoints[waypoints.length - 1])) waypoints.push([wrapLongitude(point[0]), point[1]]);
  }
  if (waypoints.length > 1 && samePlace(waypoints[waypoints.length - 1], to)) waypoints.pop();
  waypoints.push(to);
  return waypoints;
}

function sectionsBetween<Section>(waypoints: readonly LngLat[], route: (from: LngLat, to: LngLat) => Section): Section[] {
  const sections: Section[] = [];
  for (let index = 1; index < waypoints.length; index++) sections.push(route(waypoints[index - 1], waypoints[index]));
  return sections;
}

function routingProfile(waypoints: readonly LngLat[], mode: TravelMode): RoutingProfile | null {
  switch (mode) {
    case 'drive':
    case 'bus':
      return 'car';
    case 'bike':
      return 'bike';
    case 'walk':
      return 'foot';
    case 'train':
      return pathLengthMeters(waypoints) < TRAIN_ROUTED_MAXIMUM_METERS ? 'car' : null;
    default:
      return null;
  }
}

/** With `noFerries` (a train on the road route), a route over a ferry is no road route: the train then flies or goes straight.
 *  OSRM servers here refuse exclude=ferry, so their steps are checked instead; Valhalla is asked to avoid ferries, but takes
 *  one when there is no other way. */
function routingProviders(profile: RoutingProfile, waypoints: readonly LngLat[], noFerries: boolean): RoutingProvider[] {
  const coordinates = waypoints.map((point) => `${wrapLongitude(point[0]).toFixed(6)},${point[1].toFixed(6)}`).join(';');
  const routePath = `/route/v1/driving/${coordinates}?overview=full&geometries=geojson${noFerries ? '&steps=true' : ''}`;
  const providers: RoutingProvider[] = [{
    id: `fossgis-${profile}`,
    url: `https://routing.openstreetmap.de/routed-${profile}${routePath}`,
    format: 'osrm',
    noFerries,
  }];
  if (profile === 'car') {
    providers.push({ id: 'osrm', url: `https://router.project-osrm.org${routePath}`, format: 'osrm', noFerries });
  }
  const costing = { car: 'auto', bike: 'bicycle', foot: 'pedestrian' }[profile];
  const lastIndex = waypoints.length - 1;
  const request = JSON.stringify({
    // A via point is passed through: no stop there, so no U-turn and no extra leg.
    locations: waypoints.map((point, index) => index === 0 || index === lastIndex
      ? { lon: wrapLongitude(point[0]), lat: point[1] }
      : { lon: wrapLongitude(point[0]), lat: point[1], type: 'through' }),
    costing,
    ...(noFerries ? { costing_options: { [costing]: { use_ferry: 0 } } } : {}),
  });
  providers.push({
    id: 'valhalla',
    url: `https://valhalla1.openstreetmap.de/route?json=${encodeURIComponent(request)}`,
    format: 'valhalla',
    noFerries,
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
      const legs = body.trip?.status === 0 ? body.trip.legs : undefined;
      if (provider.noFerries && legs?.some((leg) => leg.maneuvers?.some((maneuver) => maneuver.type === VALHALLA_FERRY_ENTER))) {
        throw new Error('Route takes a ferry');
      }
      if (legs?.length && legs.every((leg) => leg.shape)) routed = joinSections(legs.map((leg) => decodePolyline6(leg.shape)));
    } else {
      const body = await response.json() as OsrmRouteResponse;
      const route = body.code === 'Ok' ? body.routes?.[0] : undefined;
      if (provider.noFerries && route?.legs?.some((leg) => leg.steps?.some((step) => step.mode === 'ferry'))) {
        throw new Error('Route takes a ferry');
      }
      routed = route?.geometry.coordinates;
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

export interface RoutedLeg {
  geometry: LngLat[];
  /** The geometry is a straight or great-circle stand-in because routing found no path; worth retrying. */
  fallback: boolean;
  /** Set when the mode's own network found no way: `road` is a train on the road route, `direct` a straight or
   *  great-circle line. Absent when the mode was routed on its own network (flights and lines always are). */
  substitute?: 'road' | 'direct';
}

function routedLeg(geometry: LngLat[], fallback: boolean, substitute?: RoutedLeg['substitute']): RoutedLeg {
  return substitute ? { geometry, fallback, substitute } : { geometry, fallback };
}

/** A boat follows the sea lanes between consecutive waypoints; a stretch no lane joins crosses on the great circle,
 *  and without the lanes (the network did not load) the whole way does. */
async function routeBoat(waypoints: readonly LngLat[], signal?: AbortSignal): Promise<RoutedLeg> {
  try {
    const sections: LngLat[][] = [];
    let fallback = false;
    for (let index = 1; index < waypoints.length; index++) {
      const section = await routeSea(waypoints[index - 1], waypoints[index]);
      signal?.throwIfAborted();
      if (!section) fallback = true;
      sections.push(section ?? greatCirclePath(waypoints[index - 1], waypoints[index]));
    }
    return routedLeg(sections.length === 1 ? sections[0] : joinSections(sections), fallback, fallback ? 'direct' : undefined);
  } catch {
    signal?.throwIfAborted();
  }
  return routedLeg(pathThrough(waypoints, 'sea'), true, 'direct');
}

/** Railway between consecutive waypoints, requested together; null as soon as one stretch has none. */
async function routeRailThrough(waypoints: readonly LngLat[], signal?: AbortSignal): Promise<LngLat[] | null> {
  if (waypoints.length === 2) return routeRail(waypoints[0], waypoints[1], signal);
  const abandon = new AbortController();
  const sectionSignal = signal ? AbortSignal.any([signal, abandon.signal]) : abandon.signal;
  try {
    const sections = await Promise.all(sectionsBetween(waypoints, async (from, to) => {
      const section = await routeRail(from, to, sectionSignal);
      if (!section) abandon.abort();
      return section;
    }));
    if (!sections.every((section): section is LngLat[] => section !== null)) return null;
    // Each stretch is tied to the exact via point by a straight connector off the track; leaving those out, the train
    // passes the via where the track runs nearest, as a car passes it on the road, instead of going out to it and back.
    const lastIndex = sections.length - 1;
    const onTrack = sections
      .map((section, index) => section.slice(index === 0 ? 0 : 1, index === lastIndex ? section.length : -1))
      .filter((section) => section.length > 0);
    return simplifyPath(joinSections(onTrack), ROUTED_MAXIMUM_POINTS);
  } catch (error) {
    signal?.throwIfAborted();
    if (abandon.signal.aborted) return null;
    throw error;
  } finally {
    abandon.abort();
  }
}

function pathThrough(waypoints: readonly LngLat[], mode: TravelMode): LngLat[] {
  if (waypoints.length === 2) {
    if (mode === 'flight') return flightPath(waypoints[0], waypoints[1]);
    return mode === 'sea' ? greatCirclePath(waypoints[0], waypoints[1]) : straightPath(waypoints[0], waypoints[1]);
  }
  if (mode === 'flight') return flightPathThrough(waypoints);
  return joinSections(sectionsBetween(waypoints, mode === 'sea' ? greatCirclePath : straightPath));
}

/** Routed geometries are shared with the cache: treat them as immutable. `via`: points the route must pass through, in order. */
export async function routeLeg(
  from: LngLat,
  to: LngLat,
  mode: TravelMode,
  signal?: AbortSignal,
  via?: readonly LngLat[],
): Promise<RoutedLeg> {
  signal?.throwIfAborted();
  const waypoints = routeWaypoints(from, via, to);
  if (mode === 'sea') return routeBoat(waypoints, signal);
  if (mode === 'train') {
    const railway = await routeRailThrough(waypoints, signal);
    if (railway) return routedLeg(railway, false);
  }
  const profile = routingProfile(waypoints, mode);
  if (!profile) return routedLeg(pathThrough(waypoints, mode), false, mode === 'train' ? 'direct' : undefined);

  const trainOnRoad = mode === 'train';
  const roadSubstitute = trainOnRoad ? 'road' : undefined;
  const cacheKey = `${profile}${trainOnRoad ? '-no-ferry' : ''}|${waypoints.map((point) => `${point[0].toFixed(5)},${point[1].toFixed(5)}`).join('|')}`;
  const cached = routeCache.get(cacheKey);
  if (cached) return routedLeg(cached, false, roadSubstitute);

  return runRouteRequest(async () => {
    for (const provider of routingProviders(profile, waypoints, trainOnRoad)) {
      signal?.throwIfAborted();
      if ((providerUnavailableUntil.get(provider.id) ?? 0) > Date.now()) continue;
      try {
        const routed = await fetchRoute(provider, signal);
        signal?.throwIfAborted();
        const geometry = prepareRoutedPath(routed, from, to);
        routeCache.set(cacheKey, geometry);
        return routedLeg(geometry, false, roadSubstitute);
      } catch {
        signal?.throwIfAborted();
      }
    }
    return routedLeg(pathThrough(waypoints, mode), true, 'direct');
  }, signal);
}

/** The path drawn without routing: flights on their arc round closed airspace, boats on the great circle, the rest straight on the map.
 *  With via points: through each in order, a flight on a smooth curve that goes where the user put it. */
export function directPath(from: LngLat, to: LngLat, mode: TravelMode, via?: readonly LngLat[]): LngLat[] {
  return pathThrough(routeWaypoints(from, via, to), mode);
}

