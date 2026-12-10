import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LngLat } from '../core/types';
import { routeLeg } from './routing';

const fetchMock = vi.fn<typeof fetch>();
// The request queue remembers when it last started a request: every test gets a later hour, so it starts idle.
let testClock = Date.UTC(2026, 0, 1);

const routeResponse = (coordinates: LngLat[]): Response =>
  new Response(JSON.stringify({ code: 'Ok', routes: [{ geometry: { type: 'LineString', coordinates } }] }));

/** Runs the request queue's timers until the result is in. */
async function settled<Result>(pending: Promise<Result>): Promise<Result> {
  const outcome = pending.then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );
  await vi.advanceTimersByTimeAsync(5000);
  const result = await outcome;
  if ('error' in result) throw result.error;
  return result.value;
}

beforeEach(() => {
  testClock += 3_600_000;
  vi.useFakeTimers({ now: testClock });
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('routeLeg', () => {
  it('routes a drive on the car service and returns a path that starts and ends exactly at the stops', async () => {
    const from: LngLat = [126.9706, 37.5559];
    const to: LngLat = [129.0403, 35.1151];
    fetchMock.mockResolvedValue(routeResponse([[126.9712, 37.5561], [127.9, 36.4], [129.0399, 35.1149]]));

    const { geometry, fallback } = await settled(routeLeg(from, to, 'drive'));

    expect(String(fetchMock.mock.calls[0][0])).toBe(
      'https://routing.openstreetmap.de/routed-car/route/v1/driving/126.970600,37.555900;129.040300,35.115100?overview=full&geometries=geojson',
    );
    expect(fallback).toBe(false);
    expect(geometry).toEqual([from, [126.9712, 37.5561], [127.9, 36.4], [129.0399, 35.1149], to]);
  });

  it('uses the bike and foot services for those modes', async () => {
    fetchMock.mockImplementation(async () => routeResponse([[2.35, 48.85], [2.36, 48.86]]));
    await settled(routeLeg([2.35, 48.85], [2.36, 48.86], 'bike'));
    await settled(routeLeg([2.35, 48.85], [2.36, 48.86], 'walk'));
    expect(fetchMock.mock.calls.map((call) => /routed-(\w+)/.exec(String(call[0]))?.[1])).toEqual(['bike', 'foot']);
  });

  it('answers a repeated request from its cache', async () => {
    fetchMock.mockImplementation(async () => routeResponse([[13.4, 52.52], [11.58, 48.14]]));
    const first = await settled(routeLeg([13.4, 52.52], [11.58, 48.14], 'drive'));
    const second = await settled(routeLeg([13.4000004, 52.52], [11.58, 48.14], 'drive'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(second.geometry).toBe(first.geometry);
  });

  it('falls back to a straight densified path when the service finds no route', async () => {
    const from: LngLat = [126.53, 33.5];
    const to: LngLat = [126.98, 37.57];
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ code: 'NoRoute', message: 'Impossible route between points' }), { status: 400 }));

    const { geometry, fallback } = await settled(routeLeg(from, to, 'drive'));

    expect(fallback).toBe(true);
    expect(geometry[0]).toEqual(from);
    expect(geometry[geometry.length - 1]).toEqual(to);
    expect(geometry.length).toBeGreaterThan(5);
  });

  it('falls back on a network failure and tries the service again next time', async () => {
    const from: LngLat = [-0.1276, 51.5072];
    const to: LngLat = [-1.2577, 51.752];
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    expect((await settled(routeLeg(from, to, 'drive'))).fallback).toBe(true);

    fetchMock.mockResolvedValueOnce(routeResponse([from, [-0.7, 51.6], to]));
    const retried = await settled(routeLeg(from, to, 'drive'));
    expect(retried).toEqual({ geometry: [from, [-0.7, 51.6], to], fallback: false });
  });

  it('rejects when aborted, both before and during the request', async () => {
    const controller = new AbortController();
    fetchMock.mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
        }),
    );
    const pending = routeLeg([4.9, 52.37], [4.48, 51.92], 'drive', controller.signal);
    const outcome = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    await vi.advanceTimersByTimeAsync(2000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    controller.abort();
    await outcome;

    await expect(routeLeg([4.9, 52.37], [4.48, 51.92], 'drive', controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('draws flights, sea legs and plain lines without asking the network', async () => {
    for (const mode of ['flight', 'sea', 'line'] as const) {
      const { geometry, fallback } = await routeLeg([126.45, 37.46], [2.55, 49.01], mode);
      expect(fallback).toBe(false);
      expect(geometry.length).toBeGreaterThan(100);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('approximates a train by road only below 1500 km', async () => {
    fetchMock.mockImplementation(async () => routeResponse([[2.37, 48.84], [4.86, 45.76]]));
    const short = await settled(routeLeg([2.37, 48.84], [4.86, 45.76], 'train'));
    expect(String(fetchMock.mock.calls[0][0])).toContain('/routed-car/');
    expect(short.fallback).toBe(false);

    const long = await routeLeg([37.62, 55.75], [131.89, 43.12], 'train');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(long.fallback).toBe(false);
    expect(long.geometry[long.geometry.length - 1]).toEqual([131.89, 43.12]);
  });

  it('simplifies a very long route to about 3000 points and keeps the endpoints', async () => {
    const from: LngLat = [-9.14, 38.72];
    const to: LngLat = [30.52, 50.45];
    const detailed: LngLat[] = Array.from({ length: 40_000 }, (_, index): LngLat => {
      const progress = index / 39_999;
      return [from[0] + (to[0] - from[0]) * progress, from[1] + (to[1] - from[1]) * progress + Math.sin(index / 7) * 0.05];
    });
    fetchMock.mockResolvedValue(routeResponse(detailed));

    const { geometry } = await settled(routeLeg(from, to, 'drive'));

    expect(geometry.length).toBeLessThanOrEqual(3002);
    expect(geometry.length).toBeGreaterThan(2500);
    expect(geometry[0]).toEqual(from);
    expect(geometry[geometry.length - 1]).toEqual(to);
  });
});
