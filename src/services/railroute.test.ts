import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LngLat } from '../core/types';
import { distanceMeters, pathLengthMeters } from '../core/geo';
import { greatCirclePath } from './geometry';
import type { routeRail as RouteRail } from './railroute';

type RouteHandler = (from: LngLat, to: LngLat, init?: RequestInit) => Response | Promise<Response>;

const fetchMock = vi.fn<typeof fetch>();
let routeRail: typeof RouteRail;

const PROFILE_UPLOAD_URL = 'https://brouter.de/brouter/profile';
const PROFILE_ID = 'custom_1797068623957';
const seoul: LngLat = [126.9706, 37.5559];
const busan: LngLat = [129.0403, 35.1151];
const paris: LngLat = [2.3522, 48.8566];
const lyon: LngLat = [4.8357, 45.764];
const berlin: LngLat = [13.405, 52.52];
const parisBerlinWaypoints = greatCirclePath(paris, berlin, 350_000);

function requestedEndpoints(input: Parameters<typeof fetch>[0]): [LngLat, LngLat] {
  const lonlats = new URL(String(input)).searchParams.get('lonlats')!;
  const [from, to] = lonlats.split('|').map((pair) => pair.split(',').map(Number) as LngLat);
  return [from, to];
}

const profileUploaded = (profileId = PROFILE_ID): Response => new Response(JSON.stringify({ profileid: profileId }));

/** Answers profile uploads with `upload` and route requests with `route`. */
function serve(route: RouteHandler, upload: (init?: RequestInit) => Response | Promise<Response> = () => profileUploaded()): void {
  fetchMock.mockImplementation(async (input, init) =>
    String(input) === PROFILE_UPLOAD_URL ? upload(init) : route(...requestedEndpoints(input), init));
}

const uploadCalls = () => fetchMock.mock.calls.filter((call) => String(call[0]) === PROFILE_UPLOAD_URL);
const routeCalls = () => fetchMock.mock.calls.filter((call) => String(call[0]) !== PROFILE_UPLOAD_URL);
const requestedChunks = () => routeCalls().map((call) => requestedEndpoints(call[0]));

function brouterResponse(path: LngLat[], lengthMeters = pathLengthMeters(path)): Response {
  return new Response(JSON.stringify({
    type: 'FeatureCollection',
    features: [{
      type: 'Feature',
      properties: { 'track-length': String(Math.round(lengthMeters)) },
      geometry: { type: 'LineString', coordinates: path.map(([longitude, latitude]) => [longitude, latitude, 35.25]) },
    }],
  }));
}

const snapToStation = (point: LngLat): LngLat => [Math.round(point[0] * 100) / 100, Math.round(point[1] * 100) / 100];

/** A route through the stations nearest to both ends, `detour` times as long as the straight line. */
function railBetween(from: LngLat, to: LngLat, detour = 1): Response {
  const start = snapToStation(from);
  const end = snapToStation(to);
  return brouterResponse([start, [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2], end], detour * distanceMeters(from, to));
}

/** `point` moved by kilometres east and north (flat approximation, fine at these scales). */
const moved = (point: LngLat, eastKm: number, northKm: number): LngLat =>
  [point[0] + eastKm / (111.195 * Math.cos(point[1] * Math.PI / 180)), point[1] + northKm / 111.195];

/** A route bowing sideways so that its drawn path is about `ratio` times the straight line. */
function bowedRail(from: LngLat, to: LngLat, ratio: number): Response {
  const halfKm = distanceMeters(from, to) / 2000;
  const apex = moved([(from[0] + to[0]) / 2, (from[1] + to[1]) / 2], Math.sqrt((ratio * halfKm) ** 2 - halfKm ** 2), 0);
  return brouterResponse([snapToStation(from), apex, snapToStation(to)]);
}

const stalled = (signal?: AbortSignal | null): Promise<Response> =>
  new Promise<Response>((_resolve, reject) => {
    signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
  });

const noTrack = (): Response => new Response('no track found at pass=0\n', { status: 400 });

const near = (a: LngLat, b: LngLat, meters = 1): boolean => distanceMeters(a, b) < meters;

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  // Static imports would share cached routes, the uploaded profile and breaker state between independent scenarios.
  ({ routeRail } = await import('./railroute'));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('routeRail', () => {
  it('reads the track without elevation and starts and ends exactly at the stops', async () => {
    serve(() => brouterResponse([[126.970624, 37.5559], [128.1, 36.2], [129.039936, 35.115599]]));

    const path = await routeRail(seoul, busan);

    expect(String(routeCalls()[0][0])).toBe(
      `https://brouter.de/brouter?lonlats=126.970600,37.555900|129.040300,35.115100&profile=${PROFILE_ID}&alternativeidx=0&format=geojson`,
    );
    expect(path).toEqual([seoul, [126.970624, 37.5559], [128.1, 36.2], [129.039936, 35.115599], busan]);
  });

  it('uploads a profile without tram and subway tracks once and routes every request with it', async () => {
    serve((from, to) => railBetween(from, to));

    await Promise.all([routeRail(seoul, busan), routeRail(paris, lyon)]);
    await routeRail(paris, berlin);

    expect(uploadCalls()).toHaveLength(1);
    const init = uploadCalls()[0][1];
    expect(init?.method).toBe('POST');
    expect(String(init?.body)).toContain('switch railway=rail|light_rail|narrow_gauge 1');
    expect(String(init?.body)).not.toMatch(/tram|subway/);
    expect(routeCalls().every((call) => String(call[0]).includes(`&profile=${PROFILE_ID}&`))).toBe(true);
  });

  it('routes with the stock rail profile when the server refuses the upload', async () => {
    serve((from, to) => railBetween(from, to), () => new Response('', { status: 400 }));
    expect(await routeRail(seoul, busan)).not.toBeNull();
    expect(String(routeCalls()[0][0])).toContain('&profile=rail&');
  });

  it('uploads the profile again and retries once when the server has lost it', async () => {
    let uploads = 0;
    serve(
      (from, to) => (routeCalls().length === 1 ? new Response('', { status: 500 }) : railBetween(from, to)),
      () => profileUploaded(`custom_${++uploads}`),
    );

    expect(await routeRail(seoul, busan)).not.toBeNull();
    expect(await routeRail(paris, lyon)).not.toBeNull();

    expect(uploadCalls()).toHaveLength(2);
    expect(routeCalls().map((call) => new URL(String(call[0])).searchParams.get('profile'))).toEqual(['custom_1', 'custom_2', 'custom_2']);
  });

  it.each([500, 503])('skips BRouter for sixty seconds when it keeps answering HTTP %s', async (status) => {
    serve(() => new Response('', { status }));
    expect(await routeRail(seoul, busan)).toBeNull();
    expect(routeCalls()).toHaveLength(2);

    serve((from, to) => railBetween(from, to));
    expect(await routeRail(paris, lyon)).toBeNull();
    expect(routeCalls()).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await routeRail(paris, lyon)).not.toBeNull();
  });

  it('skips BRouter for sixty seconds when the profile upload fails', async () => {
    serve((from, to) => railBetween(from, to), () => new Response('', { status: 502 }));
    expect(await routeRail(seoul, busan)).toBeNull();
    expect(await routeRail(paris, lyon)).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    serve((from, to) => railBetween(from, to));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await routeRail(paris, lyon)).not.toBeNull();
    expect(uploadCalls()).toHaveLength(2);
  });

  it('answers a repeated route from its cache but asks again after a failure', async () => {
    serve(noTrack);
    expect(await routeRail(seoul, busan)).toBeNull();

    serve((from, to) => railBetween(from, to));
    const first = await routeRail(seoul, busan);
    const second = await routeRail([126.97060004, 37.5559], busan);

    expect(first).not.toBeNull();
    expect(second).toBe(first);
    expect(routeCalls()).toHaveLength(2);
  });

  it('rejects on abort and leaves BRouter available', async () => {
    const controller = new AbortController();
    serve((_from, _to, init) => stalled(init?.signal));
    const pending = routeRail(seoul, busan, controller.signal);
    await vi.advanceTimersByTimeAsync(0);
    expect(routeCalls()).toHaveLength(1);
    const outcome = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    controller.abort();
    await outcome;
    await expect(routeRail(seoul, busan, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });

    serve((from, to) => railBetween(from, to));
    expect(await routeRail(seoul, busan)).not.toBeNull();
    expect(routeCalls()).toHaveLength(2);
  });

  it('rejects on abort while the shared profile upload is still running', async () => {
    serve((from, to) => railBetween(from, to), (init) => stalled(init?.signal));
    const controller = new AbortController();
    const pending = routeRail(seoul, busan, controller.signal);
    const outcome = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    controller.abort();
    await outcome;
    expect(routeCalls()).toHaveLength(0);
  });

  it('gives up on a stalled request after twelve seconds and skips BRouter for sixty seconds', async () => {
    serve((_from, _to, init) => stalled(init?.signal));
    let settled = false;
    const pending = routeRail(seoul, busan).finally(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(11_999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toBeNull();

    serve((from, to) => railBetween(from, to));
    expect(await routeRail(paris, lyon)).toBeNull();
    expect(routeCalls()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await routeRail(paris, lyon)).not.toBeNull();
    expect(routeCalls()).toHaveLength(2);
  });

  it.each([
    [400, 'operation killed by thread-priority-watchdog after 2 seconds\n'],
    [403, 'Please, retry later!'],
  ])('routes the two halves when BRouter cuts the search short (HTTP %s)', async (status, message) => {
    serve((from, to) => (routeCalls().length === 1 ? new Response(message, { status }) : railBetween(from, to)));

    const path = await routeRail(seoul, busan);

    const halves = requestedChunks().slice(1);
    expect(halves).toHaveLength(2);
    const middle = halves[0][1];
    expect(near(halves[0][0], seoul)).toBe(true);
    expect(near(halves[1][0], middle)).toBe(true);
    expect(near(halves[1][1], busan)).toBe(true);
    expect(distanceMeters(seoul, middle)).toBeCloseTo(distanceMeters(middle, busan), -2);
    expect(path?.[0]).toEqual(seoul);
    expect(path?.[path.length - 1]).toEqual(busan);
    expect(path?.filter((point) => near(point, snapToStation(middle), 0.01))).toHaveLength(1);
  });

  it('routes a long trip in chunks of at most 350 km and joins them without repeating the joint', async () => {
    serve((from, to) => railBetween(from, to));

    const path = await routeRail(paris, berlin);

    const chunks = requestedChunks();
    expect(chunks).toHaveLength(3);
    for (let index = 0; index < chunks.length; index++) {
      expect(near(chunks[index][0], parisBerlinWaypoints[index])).toBe(true);
      expect(near(chunks[index][1], parisBerlinWaypoints[index + 1])).toBe(true);
      expect(distanceMeters(chunks[index][0], chunks[index][1])).toBeLessThanOrEqual(350_000);
    }
    expect(path).not.toBeNull();
    expect(path![0]).toEqual(paris);
    expect(path![path!.length - 1]).toEqual(berlin);
    for (let index = 1; index < path!.length; index++) expect(path![index]).not.toEqual(path![index - 1]);
    expect(path!.filter((point) => near(point, snapToStation(parisBerlinWaypoints[1]), 0.01))).toHaveLength(1);
  });

  it('cuts out a stretch travelled out and back where a waypoint snapped onto a branch line', async () => {
    const junction: LngLat = [5.5, 50.0];
    const branch: LngLat = [5.6, 50.1];
    const branchEnd: LngLat = [5.7, 50.15];
    const beyond: LngLat = [6.5, 50.5];
    serve((from, to) => {
      if (near(from, paris)) return brouterResponse([snapToStation(from), junction, branch, branchEnd]);
      if (near(from, parisBerlinWaypoints[1])) return brouterResponse([branchEnd, branch, junction, beyond, snapToStation(to)]);
      return railBetween(from, to);
    });

    const path = await routeRail(paris, berlin);

    expect(path).not.toBeNull();
    expect(path).not.toContainEqual(branch);
    expect(path).not.toContainEqual(branchEnd);
    const junctionIndex = path!.findIndex((point) => point[0] === junction[0] && point[1] === junction[1]);
    expect(path!.slice(junctionIndex, junctionIndex + 2)).toEqual([junction, beyond]);
    expect(path!.filter((point) => point[0] === junction[0] && point[1] === junction[1])).toHaveLength(1);
  });

  it('moves a waypoint 30 km sideways once when its chunk detours and keeps the straighter result', async () => {
    const shiftedWaypoints: LngLat[] = [];
    let staleLookAhead: AbortSignal | null | undefined;
    let staleLookAheadCancelledInTime = false;
    serve((from, to, init) => {
      // The chunk requested ahead from the original waypoint never answers: it must be cancelled, not awaited.
      if (near(from, parisBerlinWaypoints[1], 100)) {
        staleLookAhead = init?.signal;
        return stalled(init?.signal);
      }
      if (near(to, parisBerlinWaypoints[1], 100)) return railBetween(from, to, 2.5);
      if (Math.abs(distanceMeters(to, parisBerlinWaypoints[1]) - 30_000) < 100) {
        shiftedWaypoints.push(to);
        return railBetween(from, to, shiftedWaypoints.length === 1 ? 1.6 : 1.2);
      }
      if (near(to, parisBerlinWaypoints[2])) staleLookAheadCancelledInTime = staleLookAhead?.aborted === true;
      return railBetween(from, to);
    });

    const path = await routeRail(paris, berlin);

    expect(shiftedWaypoints).toHaveLength(2);
    expect(distanceMeters(shiftedWaypoints[0], shiftedWaypoints[1])).toBeCloseTo(60_000, -3);
    const chosen = shiftedWaypoints[1];
    expect(requestedChunks().some(([from, to]) => near(from, chosen) && near(to, parisBerlinWaypoints[2]))).toBe(true);
    expect(path).toContainEqual(snapToStation(chosen));
    expect(path).not.toContainEqual(snapToStation(parisBerlinWaypoints[1]));
    expect(path![path!.length - 1]).toEqual(berlin);
    expect(staleLookAheadCancelledInTime).toBe(true);
  });

  it('returns null when any chunk finds no track', async () => {
    serve((from, to) => (near(to, berlin) ? noTrack() : railBetween(from, to)));
    expect(await routeRail(paris, berlin)).toBeNull();
  });

  it('rejects a stop on an island without railway that BRouter snapped onto a tourist line far away', async () => {
    const jejuPort: LngLat = [126.5432, 33.518];
    const jejuAirport: LngLat = [126.4929, 33.5104];
    serve(() => brouterResponse([[126.6967, 33.4511], [126.75, 33.42], [126.7004, 33.4467]], 61_000));
    expect(await routeRail(jejuPort, jejuAirport)).toBeNull();
  });

  it.each([
    ['6 km from the track on an 8 km trip', moved(seoul, 0, 8), 6, 0, false],
    ['4 km from the track on an 8 km trip', moved(seoul, 0, 8), 0, 4, true],
    ['90 km from the track on the 329 km Seoul→Busan', busan, 0, 90, false],
    ['70 km from the track on the 329 km Seoul→Busan', busan, 70, 0, true],
  ] as const)('limits how far a stop may be from its track: %s', async (_label, to, startSnapKm, endSnapKm, accepted) => {
    serve((from, end) => brouterResponse([moved(from, startSnapKm, 0), moved(end, endSnapKm, 0)], 1.2 * distanceMeters(from, end)));
    expect(await routeRail(seoul, to) !== null).toBe(accepted);
  });

  it.each([
    ['3.2× an 8 km trip', moved(seoul, 0, 8), 3.2, false],
    ['2.8× an 8 km trip', moved(seoul, 0, 8), 2.8, true],
    ['2.2× the 329 km Seoul→Busan', busan, 2.2, false],
    ['1.9× the 329 km Seoul→Busan', busan, 1.9, true],
  ] as const)('limits how roundabout the track may be: %s', async (_label, to, detour, accepted) => {
    serve((from, end) => railBetween(from, end, detour));
    expect(await routeRail(seoul, to) !== null).toBe(accepted);
  });

  it('holds every chunk of a long trip to the same limits', async () => {
    // The last chunk runs 2.2× its straight line, although the trip as a whole would stay under 2×.
    serve((from, to) => railBetween(from, to, near(to, berlin) ? 2.2 : 1));
    expect(await routeRail(paris, berlin)).toBeNull();
  });

  it('shifts an interior waypoint that snapped implausibly far and gives up when every try does', async () => {
    serve((from, to) => (distanceMeters(to, parisBerlinWaypoints[1]) < 31_000
      ? brouterResponse([snapToStation(from), moved(to, 0, -100)], distanceMeters(from, to))
      : railBetween(from, to)));
    expect(await routeRail(paris, berlin)).toBeNull();
    expect(requestedChunks().filter(([, to]) => Math.abs(distanceMeters(to, parisBerlinWaypoints[1]) - 30_000) < 100)).toHaveLength(2);
  });

  it('holds the joined trip to its own limit when its halves pass theirs', async () => {
    // A 190 km trip cut in halves: 2.5× is fine for each 95 km half but not for the trip.
    const south = moved(seoul, 0, -190);
    serve((from, to) => (routeCalls().length === 1
      ? new Response('operation killed by thread-priority-watchdog after 2 seconds\n', { status: 400 })
      : bowedRail(from, to, 2.5)));
    expect(await routeRail(seoul, south)).toBeNull();
    expect(requestedChunks().some(([from, to]) => near(from, seoul) && distanceMeters(to, south) < 96_000)).toBe(true);
  });

  it('never runs more than two BRouter requests at once, and a long trip uses both', async () => {
    const finish: Array<() => void> = [];
    let active = 0;
    let maximumActive = 0;
    serve((from, to) => new Promise<Response>((resolve) => {
      maximumActive = Math.max(maximumActive, ++active);
      finish.push(() => {
        active--;
        resolve(railBetween(from, to));
      });
    }));

    const routes = Promise.all([routeRail(paris, berlin), routeRail(seoul, busan), routeRail(paris, lyon)]);
    await vi.advanceTimersByTimeAsync(0);
    // The long trip fills both slots: its first chunk and the next one, requested ahead.
    const started = requestedChunks().map(([from]) => from);
    expect(started).toHaveLength(2);
    expect(near(started[0], parisBerlinWaypoints[0]) && near(started[1], parisBerlinWaypoints[1])).toBe(true);
    while (finish.length > 0) {
      finish.shift()!();
      await vi.advanceTimersByTimeAsync(0);
    }

    expect((await routes).every((path) => path !== null)).toBe(true);
    expect(routeCalls()).toHaveLength(5);
    expect(maximumActive).toBe(2);
  });
});
