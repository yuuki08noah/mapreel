import type { LngLat } from '../core/types';
import { EARTH_RADIUS, distanceMeters, pathLengthMeters } from '../core/geo';
import { continuousLongitude, greatCirclePath, makeLongitudesContinuous, simplifyPath, wrapLongitude } from './geometry';
import { LruCache } from './lru';
import { createConcurrentQueue } from './rateLimit';

type BrouterAnswer =
  | { kind: 'route'; path: LngLat[]; lengthMeters: number }
  /** The server stopped the search to share its compute budget: a shorter request can still succeed. */
  | { kind: 'overloaded' }
  | { kind: 'unroutable' }
  | { kind: 'unavailable' }
  /** HTTP 5xx, which brouter.de also answers for an uploaded profile it has since deleted. */
  | { kind: 'server-error' };

interface BrouterResponse {
  features?: Array<{
    geometry?: { coordinates?: number[][] };
    properties?: { 'track-length'?: string | number };
  }>;
}

interface ChunkRequest {
  answer: Promise<BrouterAnswer>;
  controller: AbortController;
}

const BROUTER_URL = 'https://brouter.de/brouter';
const STOCK_RAIL_PROFILE = 'rail';
// The stock rail profile also follows tram and subway tracks: a stop in a city centre then snaps onto a network no main line
// reaches, and the search runs until the server kills it. This copy of it keeps to railway, light rail and narrow gauge.
const MAINLINE_PROFILE = `---context:global
assign downhillcost 0
assign downhillcutoff 1.5
assign uphillcost 0
assign uphillcutoff 1.5

---context:way
assign turncost 0
assign initialcost 0
assign costfactor
  switch railway=rail|light_rail|narrow_gauge 1
  100000

---context:node
assign initialcost 0
`;
const REQUEST_TIMEOUT_MS = 12_000;
const BREAKER_COOLDOWN_MS = 60_000;
const DIRECT_MAXIMUM_METERS = 450_000;
const CHUNK_TARGET_METERS = 350_000;
// Halving stops here, so an overloaded trip costs at most three requests per chunk.
const MINIMUM_SPLIT_METERS = CHUNK_TARGET_METERS / 2;
const DETOUR_RATIO_LIMIT = 1.8;
const WAYPOINT_SHIFT_METERS = 30_000;
// Beyond these a result is no train ride (e.g. a stop on an island without railway snapped to a tourist line far away):
// a stop farther than max(5 km, a quarter of the straight distance) from its track, or a track 3× (under 100 km) or 2× the straight distance.
const SNAP_LIMIT_MINIMUM_METERS = 5_000;
const SNAP_LIMIT_SHARE = 0.25;
const SHORT_TRIP_METERS = 100_000;
const SHORT_TRIP_MAXIMUM_RATIO = 3;
const MAXIMUM_RATIO = 2;
const ROUTED_MAXIMUM_POINTS = 3000;
const ENDPOINT_TOLERANCE_DEGREES = 1e-6;
// brouter.de answers 400 "operation killed by thread-priority-watchdog" or 403 "Please, retry later!" when it cuts a long search short.
const OVERLOAD_MESSAGE = /thread-priority-watchdog|retry later/i;
const DEGREES_TO_RADIANS = Math.PI / 180;
const RADIANS_TO_DEGREES = 180 / Math.PI;

const OVERLOADED: BrouterAnswer = { kind: 'overloaded' };
const UNROUTABLE: BrouterAnswer = { kind: 'unroutable' };
const UNAVAILABLE: BrouterAnswer = { kind: 'unavailable' };
const SERVER_ERROR: BrouterAnswer = { kind: 'server-error' };

const routeCache = new LruCache<string, LngLat[]>(100);
const runBrouterRequest = createConcurrentQueue(2);
let brouterUnavailableUntil = 0;
let profileUpload: Promise<string | null> | null = null;
let uploadedProfile: string | null = null;

function brouterAvailable(): boolean {
  return brouterUnavailableUntil <= Date.now();
}

function openBreaker(): void {
  brouterUnavailableUntil = Date.now() + BREAKER_COOLDOWN_MS;
}

/** Runs `request` with a signal that also aborts after REQUEST_TIMEOUT_MS, response body included. */
async function withTimeout<Result>(signal: AbortSignal | undefined, request: (signal: AbortSignal) => Promise<Result>): Promise<Result> {
  const controller = new AbortController();
  const onAbort = (): void => controller.abort(signal?.reason);
  signal?.addEventListener('abort', onAbort, { once: true });
  const timeout = setTimeout(() => controller.abort(new DOMException('Rail routing timed out', 'TimeoutError')), REQUEST_TIMEOUT_MS);
  try {
    signal?.throwIfAborted();
    return await request(controller.signal);
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', onAbort);
  }
}

/** `promise`'s outcome, or a rejection as soon as `signal` aborts; the shared work behind `promise` carries on for other callers. */
function waitUnlessAborted<Value>(promise: Promise<Value>, signal: AbortSignal): Promise<Value> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<Value>((resolve, reject) => {
    const onAbort = (): void => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    void promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

/** Id of the main-line profile on the server, the stock profile when the server refuses uploads, or null when it is unreachable. */
async function uploadMainlineProfile(): Promise<string | null> {
  try {
    return await withTimeout(undefined, async (signal) => {
      const response = await fetch(`${BROUTER_URL}/profile`, { method: 'POST', body: MAINLINE_PROFILE, signal });
      if (response.status === 429 || response.status >= 500) {
        openBreaker();
        return null;
      }
      const body = response.ok ? await response.json() as { profileid?: string; error?: string } | null : null;
      return body?.profileid && !body.error ? body.profileid : STOCK_RAIL_PROFILE;
    });
  } catch (error) {
    if (error instanceof SyntaxError) return STOCK_RAIL_PROFILE;
    openBreaker();
    return null;
  }
}

/** Uploaded once and shared by every request; uploaded again after a failure or once the server has lost it. */
function railProfile(): Promise<string | null> {
  profileUpload ??= runBrouterRequest(uploadMainlineProfile).then((profile) => {
    uploadedProfile = profile;
    if (profile === null) profileUpload = null;
    return profile;
  });
  return profileUpload;
}

function brouterUrl(from: LngLat, to: LngLat, profile: string): string {
  const lonlats = `${wrapLongitude(from[0]).toFixed(6)},${from[1].toFixed(6)}|${wrapLongitude(to[0]).toFixed(6)},${to[1].toFixed(6)}`;
  return `${BROUTER_URL}?lonlats=${lonlats}&profile=${profile}&alternativeidx=0&format=geojson`;
}

function parseRoute(body: BrouterResponse | null): BrouterAnswer {
  const feature = body?.features?.[0];
  const coordinates = feature?.geometry?.coordinates;
  if (!Array.isArray(coordinates) || coordinates.length === 0) return UNROUTABLE;
  const path = coordinates.map((coordinate): LngLat => [coordinate[0], coordinate[1]]);
  const reportedLength = Number(feature?.properties?.['track-length']);
  return { kind: 'route', path, lengthMeters: Number.isFinite(reportedLength) ? reportedLength : pathLengthMeters(path) };
}

async function fetchRoute(from: LngLat, to: LngLat, profile: string, signal: AbortSignal): Promise<BrouterAnswer> {
  if (!brouterAvailable()) return UNAVAILABLE;
  try {
    return await withTimeout(signal, async (requestSignal) => {
      const response = await fetch(brouterUrl(from, to, profile), { signal: requestSignal });
      if (response.ok) return parseRoute(await response.json() as BrouterResponse | null);
      if (response.status >= 500) return SERVER_ERROR;
      if (response.status === 429) {
        openBreaker();
        return UNAVAILABLE;
      }
      return OVERLOAD_MESSAGE.test(await response.text()) ? OVERLOADED : UNROUTABLE;
    });
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof SyntaxError) return UNROUTABLE;
    // A timeout, or a network failure: browsers also report a gateway error page without CORS headers this way.
    openBreaker();
    return UNAVAILABLE;
  }
}

async function requestBrouter(from: LngLat, to: LngLat, signal: AbortSignal): Promise<BrouterAnswer> {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!brouterAvailable()) return UNAVAILABLE;
    const profile = await waitUnlessAborted(railProfile(), signal);
    if (profile === null) return UNAVAILABLE;
    const answer = await runBrouterRequest(() => fetchRoute(from, to, profile, signal), signal);
    if (answer.kind !== 'server-error') return answer;
    if (profile === STOCK_RAIL_PROFILE) break;
    // brouter.de deletes uploaded profiles after a while and then answers 500: upload it again and retry once.
    if (uploadedProfile === profile) profileUpload = null;
  }
  openBreaker();
  return UNAVAILABLE;
}

function initialBearing(from: LngLat, to: LngLat): number {
  const fromLatitude = from[1] * DEGREES_TO_RADIANS;
  const toLatitude = to[1] * DEGREES_TO_RADIANS;
  const longitudeDelta = (to[0] - from[0]) * DEGREES_TO_RADIANS;
  return Math.atan2(
    Math.sin(longitudeDelta) * Math.cos(toLatitude),
    Math.cos(fromLatitude) * Math.sin(toLatitude) - Math.sin(fromLatitude) * Math.cos(toLatitude) * Math.cos(longitudeDelta),
  );
}

function offsetPoint(origin: LngLat, bearing: number, meters: number): LngLat {
  const angle = meters / EARTH_RADIUS;
  const latitude = origin[1] * DEGREES_TO_RADIANS;
  const offsetLatitude = Math.asin(Math.sin(latitude) * Math.cos(angle) + Math.cos(latitude) * Math.sin(angle) * Math.cos(bearing));
  const longitudeDelta = Math.atan2(
    Math.sin(bearing) * Math.sin(angle) * Math.cos(latitude),
    Math.cos(angle) - Math.sin(latitude) * Math.sin(offsetLatitude),
  );
  return [origin[0] + longitudeDelta * RADIANS_TO_DEGREES, offsetLatitude * RADIANS_TO_DEGREES];
}

function midpoint(from: LngLat, to: LngLat): LngLat {
  return greatCirclePath(from, to, distanceMeters(from, to) / 2)[1];
}

/** Whether `path` (`lengthMeters` long) can be a train ride from `from` to `to`: both stops near its ends and not too roundabout. */
function plausibleRail(path: LngLat[], lengthMeters: number, from: LngLat, to: LngLat): boolean {
  const straightMeters = distanceMeters(from, to);
  const snapLimitMeters = Math.max(SNAP_LIMIT_MINIMUM_METERS, SNAP_LIMIT_SHARE * straightMeters);
  const maximumRatio = straightMeters < SHORT_TRIP_METERS ? SHORT_TRIP_MAXIMUM_RATIO : MAXIMUM_RATIO;
  return distanceMeters(from, path[0]) <= snapLimitMeters
    && distanceMeters(to, path[path.length - 1]) <= snapLimitMeters
    && lengthMeters <= maximumRatio * straightMeters;
}

/** Track length over straight distance; Infinity for no route or an implausible one. */
function detourRatio(answer: BrouterAnswer, from: LngLat, to: LngLat): number {
  return answer.kind === 'route' && plausibleRail(answer.path, answer.lengthMeters, from, to)
    ? answer.lengthMeters / Math.max(distanceMeters(from, to), 1)
    : Infinity;
}

function pointKey(point: LngLat): string {
  return `${point[0]},${point[1]}`;
}

/** Appends `chunk` to `stitched` from the first point the two share, which drops the duplicated joint and any stretch
 *  travelled out and back (a waypoint snapped onto a branch line). Returns the index where the appended chunk starts. */
function appendChunk(stitched: LngLat[], chunk: LngLat[], previousChunkStart: number): number {
  const chunkIndexByPoint = new Map<string, number>();
  for (let index = 0; index < chunk.length; index++) chunkIndexByPoint.set(pointKey(chunk[index]), index);
  let joinIndex = stitched.length;
  let resumeIndex = 0;
  for (let index = previousChunkStart; index < stitched.length; index++) {
    const shared = chunkIndexByPoint.get(pointKey(stitched[index]));
    if (shared !== undefined) {
      joinIndex = index;
      resumeIndex = shared;
      break;
    }
  }
  stitched.length = joinIndex;
  for (let index = resumeIndex; index < chunk.length; index++) stitched.push(chunk[index]);
  return joinIndex;
}

/** Routes `waypoints[i] → waypoints[i + 1]` in order while the next chunk is already requested, so two chunks run at once.
 *  Overloaded chunks are halved; an interior waypoint whose chunk detours, finds no track or is implausible is shifted sideways once.
 *  Null as soon as a chunk stays without a plausible route. */
async function routeThroughWaypoints(waypoints: LngLat[], signal: AbortSignal): Promise<LngLat[] | null> {
  const requests = new Map<string, ChunkRequest>();
  function request(from: LngLat, to: LngLat): Promise<BrouterAnswer> {
    const key = `${pointKey(from)}|${pointKey(to)}`;
    let entry = requests.get(key);
    if (!entry) {
      const controller = new AbortController();
      const answer = requestBrouter(from, to, AbortSignal.any([signal, controller.signal]));
      // Abandoned look-ahead requests reject with their abort; only awaited ones matter.
      answer.catch(() => undefined);
      entry = { answer, controller };
      requests.set(key, entry);
    }
    return entry.answer;
  }
  function abandon(from: LngLat, to: LngLat): void {
    const key = `${pointKey(from)}|${pointKey(to)}`;
    requests.get(key)?.controller.abort();
    requests.delete(key);
  }

  try {
    const stitched: LngLat[] = [];
    let chunkStart = 0;
    for (let index = 0; index + 1 < waypoints.length; index++) {
      const from = waypoints[index];
      let to = waypoints[index + 1];
      const pending = request(from, to);
      const next = waypoints[index + 2];
      if (next) void request(to, next);
      let answer = await pending;
      if (answer.kind === 'unavailable') return null;
      if (answer.kind === 'overloaded') {
        if (distanceMeters(from, to) <= MINIMUM_SPLIT_METERS) return null;
        waypoints.splice(index + 1, 0, midpoint(from, to));
        index--;
        continue;
      }
      if (next && detourRatio(answer, from, to) > DETOUR_RATIO_LIMIT) {
        const course = initialBearing(to, next);
        const shifted = [course + Math.PI / 2, course - Math.PI / 2].map((bearing) => offsetPoint(to, bearing, WAYPOINT_SHIFT_METERS));
        const answers = await Promise.all(shifted.map((waypoint) => request(from, waypoint)));
        if (answers.some((candidate) => candidate.kind === 'unavailable')) return null;
        const original = to;
        for (let candidate = 0; candidate < shifted.length; candidate++) {
          if (detourRatio(answers[candidate], from, shifted[candidate]) < detourRatio(answer, from, to)) {
            answer = answers[candidate];
            to = shifted[candidate];
          }
        }
        if (to !== original) {
          abandon(original, next);
          waypoints[index + 1] = to;
        }
      }
      if (answer.kind !== 'route' || !plausibleRail(answer.path, answer.lengthMeters, from, to)) return null;
      chunkStart = appendChunk(stitched, answer.path, chunkStart);
    }
    return stitched;
  } finally {
    for (const { controller } of requests.values()) controller.abort();
  }
}

/** Mirrors the road router: the leg has to start and end exactly at the stops, not at the stations BRouter snapped to. */
function connectEndpoints(routed: LngLat[], from: LngLat, to: LngLat): LngLat[] {
  // Two points are held back for the exact stop positions added below.
  const path = simplifyPath(makeLongitudesContinuous(routed, from[0]), ROUTED_MAXIMUM_POINTS - 2);
  const first = path[0];
  if (Math.abs(first[0] - from[0]) > ENDPOINT_TOLERANCE_DEGREES || Math.abs(first[1] - from[1]) > ENDPOINT_TOLERANCE_DEGREES) {
    path.unshift([from[0], from[1]]);
  }
  const last = path[path.length - 1];
  const endLongitude = continuousLongitude(to[0], last[0]);
  if (path.length < 2 || Math.abs(last[0] - endLongitude) > ENDPOINT_TOLERANCE_DEGREES || Math.abs(last[1] - to[1]) > ENDPOINT_TOLERANCE_DEGREES) {
    path.push([endLongitude, to[1]]);
  }
  return path;
}

/** Path along railway tracks from `from` to `to` (both endpoints included, [lng,lat] only), or null when no rail route could be found.
 *  Rejects only on abort. Results are shared with the cache: treat them as immutable. */
export async function routeRail(from: LngLat, to: LngLat, signal?: AbortSignal): Promise<LngLat[] | null> {
  signal?.throwIfAborted();
  const cacheKey = `${from[0].toFixed(5)},${from[1].toFixed(5)}|${to[0].toFixed(5)},${to[1].toFixed(5)}`;
  const cached = routeCache.get(cacheKey);
  if (cached) return cached;
  if (!brouterAvailable()) return null;

  const waypoints = distanceMeters(from, to) > DIRECT_MAXIMUM_METERS
    ? greatCirclePath(from, to, CHUNK_TARGET_METERS)
    : [from, to];
  const routed = await routeThroughWaypoints(waypoints, signal ?? new AbortController().signal);
  signal?.throwIfAborted();
  if (!routed) return null;
  const path = connectEndpoints(routed, from, to);
  if (!plausibleRail(path, pathLengthMeters(path), from, to)) return null;
  routeCache.set(cacheKey, path);
  return path;
}
