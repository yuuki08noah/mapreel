import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LngLat } from '../core/types';
import { greatCirclePath } from './geometry';
import type { routeLeg as RouteLeg } from './routing';

const fetchMock = vi.fn<typeof fetch>();
const routeRailMock = vi.hoisted(() => vi.fn<(from: LngLat, to: LngLat, signal?: AbortSignal) => Promise<LngLat[] | null>>());
let routeLeg: typeof RouteLeg;

vi.mock('./railroute', () => ({ routeRail: routeRailMock }));

const routeResponse = (coordinates: LngLat[]): Response =>
  new Response(JSON.stringify({ code: 'Ok', routes: [{ geometry: { type: 'LineString', coordinates } }] }));

const valhallaResponse = (): Response =>
  new Response(JSON.stringify({ trip: { status: 0, legs: [{ shape: '_izlhA~rlgdF_{geC~ywl@_kwzCn`{nI' }] } }));

/** The land map sea routes are checked against, as the browser fetches it. */
const countriesAtlas = readFileSync('node_modules/world-atlas/countries-50m.json', 'utf8');
const BUSAN: LngLat = [129.0081, 35.097];
const JEJU: LngLat = [126.5219, 33.5101];

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  routeRailMock.mockReset();
  routeRailMock.mockResolvedValue(null);
  // Static imports would share cached routes and circuit state between independent scenarios.
  ({ routeLeg } = await import('./routing'));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('routeLeg', () => {
  it('routes a drive on the car service and starts and ends exactly at the stops', async () => {
    const from: LngLat = [126.9706, 37.5559];
    const to: LngLat = [129.0403, 35.1151];
    fetchMock.mockResolvedValue(routeResponse([[126.9712, 37.5561], [127.9, 36.4], [129.0399, 35.1149]]));

    const { geometry, fallback } = await routeLeg(from, to, 'drive');

    expect(String(fetchMock.mock.calls[0][0])).toBe(
      'https://routing.openstreetmap.de/routed-car/route/v1/driving/126.970600,37.555900;129.040300,35.115100?overview=full&geometries=geojson',
    );
    expect(fallback).toBe(false);
    expect(geometry).toEqual([from, [126.9712, 37.5561], [127.9, 36.4], [129.0399, 35.1149], to]);
  });

  it('uses the bike and foot services for those modes', async () => {
    fetchMock.mockImplementation(async () => routeResponse([[2.35, 48.85], [2.36, 48.86]]));
    await routeLeg([2.35, 48.85], [2.36, 48.86], 'bike');
    await routeLeg([2.35, 48.85], [2.36, 48.86], 'walk');
    expect(fetchMock.mock.calls.map((call) => /routed-(\w+)/.exec(String(call[0]))?.[1])).toEqual(['bike', 'foot']);
  });

  it('answers a repeated successful request from its cache', async () => {
    fetchMock.mockImplementation(async () => routeResponse([[13.4, 52.52], [11.58, 48.14]]));
    const first = await routeLeg([13.4, 52.52], [11.58, 48.14], 'drive');
    const second = await routeLeg([13.4000004, 52.52], [11.58, 48.14], 'drive');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(second.geometry).toBe(first.geometry);
  });

  it('falls back only after all providers find no route', async () => {
    const from: LngLat = [126.53, 33.5];
    const to: LngLat = [126.98, 37.57];
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ code: 'NoRoute' }), { status: 400 }));

    const { geometry, fallback } = await routeLeg(from, to, 'drive');

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fallback).toBe(true);
    expect(geometry[0]).toEqual(from);
    expect(geometry[geometry.length - 1]).toEqual(to);
    expect(geometry.length).toBeGreaterThan(5);
  });

  it('does not cache failures and can route the same leg on the next request', async () => {
    const from: LngLat = [-0.1276, 51.5072];
    const to: LngLat = [-1.2577, 51.752];
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    expect((await routeLeg(from, to, 'drive')).fallback).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(3);

    fetchMock.mockResolvedValueOnce(routeResponse([from, [-0.7, 51.6], to]));
    expect(await routeLeg(from, to, 'drive')).toEqual({ geometry: [from, [-0.7, 51.6], to], fallback: false });
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('starts three requests together and starts another as soon as a slot opens', async () => {
    const finish: Array<() => void> = [];
    let active = 0;
    let maximumActive = 0;
    fetchMock.mockImplementation(() => new Promise<Response>((resolve) => {
      maximumActive = Math.max(maximumActive, ++active);
      finish.push(() => {
        active--;
        resolve(routeResponse([[0, 0], [1, 1]]));
      });
    }));
    const pending = Promise.all(Array.from({ length: 5 }, (_, index) =>
      routeLeg([index, 0], [index + 1, 1], 'drive')));
    expect(fetchMock).toHaveBeenCalledTimes(3);
    finish[0]();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    finish[1]();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(5);
    finish[2]();
    finish[3]();
    finish[4]();
    expect((await pending).every((result) => !result.fallback)).toBe(true);
    expect(maximumActive).toBe(3);
  });

  it('times out a stalled provider after seven seconds and uses the next provider', async () => {
    let firstSignal: AbortSignal | null | undefined;
    fetchMock.mockImplementationOnce((_url, init) => new Promise<Response>((_resolve, reject) => {
      firstSignal = init?.signal;
      firstSignal?.addEventListener('abort', () => reject(firstSignal?.reason), { once: true });
    }));
    fetchMock.mockImplementation(async () => routeResponse([[126.97, 37.55], [128.9, 37.75]]));
    const pending = routeLeg([126.97, 37.55], [128.9, 37.75], 'drive');
    await vi.advanceTimersByTimeAsync(6999);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect((await pending).fallback).toBe(false);
    expect(firstSignal?.aborted).toBe(true);
    expect(String(fetchMock.mock.calls[1][0])).toContain('router.project-osrm.org/route/v1/driving/');
    await routeLeg([126.98, 37.55], [128.9, 37.75], 'drive');
    expect(String(fetchMock.mock.calls[2][0])).toContain('router.project-osrm.org/');
  });

  it.each([429, 503])('skips a provider returning HTTP %s for sixty seconds', async (status) => {
    fetchMock.mockResolvedValueOnce(new Response('', { status }));
    fetchMock.mockImplementation(async () => routeResponse([[0, 0], [1, 1]]));
    await routeLeg([0, 0], [1, 1], 'drive');
    await routeLeg([1, 0], [2, 1], 'drive');
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(String(fetchMock.mock.calls[2][0])).toContain('router.project-osrm.org/');
    await vi.advanceTimersByTimeAsync(60_000);
    await routeLeg([2, 0], [3, 1], 'drive');
    expect(String(fetchMock.mock.calls[3][0])).toContain('routing.openstreetmap.de/routed-car/');
  });

  it('uses Valhalla after both driving providers fail and decodes its polyline6 shape', async () => {
    const from: LngLat = [-120.2, 38.5];
    const to: LngLat = [-126.453, 43.252];
    fetchMock.mockResolvedValueOnce(new Response('', { status: 400 }));
    fetchMock.mockResolvedValueOnce(new Response('', { status: 400 }));
    fetchMock.mockResolvedValueOnce(valhallaResponse());
    const result = await routeLeg(from, to, 'drive');
    expect(result).toEqual({ geometry: [from, [-120.95, 40.7], to], fallback: false });
    const url = new URL(String(fetchMock.mock.calls[2][0]));
    expect(url.origin).toBe('https://valhalla1.openstreetmap.de');
    expect(JSON.parse(url.searchParams.get('json')!)).toEqual({
      locations: [{ lon: from[0], lat: from[1] }, { lon: to[0], lat: to[1] }],
      costing: 'auto',
    });
  });

  it.each([['bike', 'bicycle'], ['walk', 'pedestrian']] as const)('falls back directly to Valhalla for %s', async (mode, costing) => {
    fetchMock.mockResolvedValueOnce(new Response('', { status: 400 }));
    fetchMock.mockResolvedValueOnce(valhallaResponse());
    expect((await routeLeg([-120.2, 38.5], [-126.453, 43.252], mode)).fallback).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const url = new URL(String(fetchMock.mock.calls[1][0]));
    expect(url.origin).toBe('https://valhalla1.openstreetmap.de');
    expect(JSON.parse(url.searchParams.get('json')!).costing).toBe(costing);
  });

  it('rejects immediately on abort without trying another provider or tripping its circuit', async () => {
    const controller = new AbortController();
    fetchMock.mockImplementationOnce((_url, init) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
    }));
    const pending = routeLeg([4.9, 52.37], [4.48, 51.92], 'drive', controller.signal);
    const outcome = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    controller.abort();
    await outcome;
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await expect(routeLeg([4.9, 52.37], [4.48, 51.92], 'drive', controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    fetchMock.mockResolvedValueOnce(routeResponse([[4.9, 52.37], [4.48, 51.92]]));
    expect((await routeLeg([4.9, 52.37], [4.48, 51.92], 'drive')).fallback).toBe(false);
    expect(String(fetchMock.mock.calls[1][0])).toContain('routing.openstreetmap.de/routed-car/');
  });

  it('removes an aborted queued leg without sending its request', async () => {
    const finish: Array<() => void> = [];
    fetchMock.mockImplementation(() => new Promise<Response>((resolve) => {
      finish.push(() => resolve(routeResponse([[0, 0], [1, 1]])));
    }));
    const active = Array.from({ length: 3 }, (_, index) => routeLeg([index, 0], [index + 1, 1], 'drive'));
    const controller = new AbortController();
    const cancelled = routeLeg([10, 0], [11, 1], 'drive', controller.signal);
    const outcome = expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
    controller.abort();
    await outcome;
    for (const resolve of finish) resolve();
    await Promise.all(active);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('draws flights and plain lines without asking the network', async () => {
    for (const mode of ['flight', 'line'] as const) {
      const { geometry, fallback } = await routeLeg([126.45, 37.46], [2.55, 49.01], mode);
      expect(fallback).toBe(false);
      expect(geometry.length).toBeGreaterThan(2);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('routes a bus on the car services, like a drive', async () => {
    fetchMock.mockResolvedValue(routeResponse([[126.98, 37.57], [127.5, 36.6], [129.04, 35.12]]));
    const { geometry, fallback } = await routeLeg([126.98, 37.57], [129.04, 35.12], 'bus');
    expect(String(fetchMock.mock.calls[0][0])).toContain('/routed-car/');
    expect(fallback).toBe(false);
    expect(geometry).toEqual([[126.98, 37.57], [127.5, 36.6], [129.04, 35.12]]);
  });

  it('follows the railway when there is one, without asking the road services', async () => {
    const from: LngLat = [126.97, 37.55];
    const to: LngLat = [129.04, 35.11];
    const railway: LngLat[] = [from, [127.43, 36.33], to];
    routeRailMock.mockResolvedValue(railway);
    expect(await routeLeg(from, to, 'train')).toEqual({ geometry: railway, fallback: false });
    expect(routeRailMock).toHaveBeenCalledWith(from, to, undefined);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('approximates a train without a railway by road only below 1500 km', async () => {
    fetchMock.mockImplementation(async () => routeResponse([[2.37, 48.84], [4.86, 45.76]]));
    const short = await routeLeg([2.37, 48.84], [4.86, 45.76], 'train');
    expect(String(fetchMock.mock.calls[0][0])).toContain('/routed-car/');
    expect(short.fallback).toBe(false);
    const long = await routeLeg([37.62, 55.75], [131.89, 43.12], 'train');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(long.fallback).toBe(false);
    expect(long.geometry[long.geometry.length - 1]).toEqual([131.89, 43.12]);
    expect(routeRailMock).toHaveBeenCalledTimes(2);
  });

  it('draws a train with neither railway nor road as a straight stand-in', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    const { geometry, fallback } = await routeLeg([2.37, 48.84], [4.86, 45.76], 'train');
    expect(fallback).toBe(true);
    expect(geometry[0]).toEqual([2.37, 48.84]);
    expect(geometry[geometry.length - 1]).toEqual([4.86, 45.76]);
  });

  it('sails a boat along the sea lanes instead of the great circle, fetching the land map once', async () => {
    fetchMock.mockImplementation(async () => new Response(countriesAtlas));
    const { geometry, fallback } = await routeLeg(BUSAN, JEJU, 'sea');
    expect(fallback).toBe(false);
    expect(geometry[0]).toEqual(BUSAN);
    expect(geometry[geometry.length - 1]).toEqual(JEJU);
    expect(geometry).not.toEqual(greatCirclePath(BUSAN, JEJU));
    await routeLeg(JEJU, BUSAN, 'sea');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('crosses on the great circle as a stand-in when the sea lanes cannot be loaded, and loads them for the next leg', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    expect(await routeLeg(BUSAN, JEJU, 'sea')).toEqual({ geometry: greatCirclePath(BUSAN, JEJU), fallback: true });
    fetchMock.mockImplementation(async () => new Response(countriesAtlas));
    expect((await routeLeg(BUSAN, JEJU, 'sea')).fallback).toBe(false);
  });

  it('simplifies a very long route and keeps the endpoints', async () => {
    const from: LngLat = [-9.14, 38.72];
    const to: LngLat = [30.52, 50.45];
    const detailed: LngLat[] = Array.from({ length: 4000 }, (_, index): LngLat => {
      const progress = index / 3999;
      return [from[0] + (to[0] - from[0]) * progress, from[1] + (to[1] - from[1]) * progress + Math.sin(index / 7) * 0.05];
    });
    fetchMock.mockResolvedValue(routeResponse(detailed));
    const { geometry } = await routeLeg(from, to, 'drive');
    expect(geometry.length).toBeLessThanOrEqual(3000);
    expect(geometry.length).toBeGreaterThan(2500);
    expect(geometry[0]).toEqual(from);
    expect(geometry[geometry.length - 1]).toEqual(to);
  });
});
