import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fitWithin, importTrack } from './importers';

const fetchMock = vi.fn<typeof fetch>();

const geoJsonFile = (features: unknown[]): File =>
  new File([JSON.stringify({ type: 'FeatureCollection', features })], 'trip.geojson', { type: 'application/geo+json' });
const lineFeature = (coordinates: number[][]): unknown => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates } });

/** Answers reverse geocoding with a neighbourhood name per coordinate and the given city. */
function answerReverseGeocoding(cityOf: (latitude: number) => string): void {
  fetchMock.mockImplementation(async (input) => {
    const parameters = new URL(String(input)).searchParams;
    const latitude = Number(parameters.get('lat'));
    const name = `동네 ${parameters.get('lat')}`;
    return new Response(JSON.stringify({ name, display_name: name, type: 'administrative', addresstype: 'suburb', address: { city: cityOf(latitude), country: '대한민국', country_code: 'kr' } }));
  });
}

async function importWithTimers(file: File) {
  const pending = importTrack(file);
  const outcome = pending.then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );
  await vi.advanceTimersByTimeAsync(30_000);
  const result = await outcome;
  if ('error' in result) throw result.error;
  return result.value;
}

beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2026, 0, 1) });
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('importTrack', () => {
  it('names track endpoints after their city when each lies in a different one', async () => {
    answerReverseGeocoding((latitude) => (latitude > 36 ? '서울특별시' : '부산광역시'));
    const { stops, legGeometries } = await importWithTimers(geoJsonFile([lineFeature([[126.98, 37.57], [127.9, 36.4], [129.07, 35.18]])]));
    expect(stops.map((stop) => stop.name)).toEqual(['서울특별시', '부산광역시']);
    expect(legGeometries).toEqual([[[126.98, 37.57], [127.9, 36.4], [129.07, 35.18]]]);
  });

  it('uses the finer place name for stops that share a city', async () => {
    answerReverseGeocoding(() => '서울특별시');
    const { stops } = await importWithTimers(geoJsonFile([lineFeature([[126.9, 37.5], [127.1, 37.6]])]));
    expect(stops.map((stop) => stop.name)).toEqual(['동네 37.50000', '동네 37.60000']);
  });

  it('keeps waypoint names without asking the geocoder and falls back to coordinates when it fails', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    const { stops } = await importWithTimers(
      geoJsonFile([
        { type: 'Feature', properties: { name: '출발' }, geometry: { type: 'Point', coordinates: [126.98, 37.57] } },
        lineFeature([[126.98, 37.57], [127.9, 36.4], [128.6, 35.87]]),
      ]),
    );
    expect(stops.map((stop) => stop.name)).toEqual(['출발', '35.8700, 128.6000']);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('explains what is wrong with a file it cannot use', async () => {
    await expect(importTrack(new File(['{ "type": "FeatureCollection", "features": [] }'], 'empty.geojson'))).rejects.toMatchObject({
      messages: { en: 'This file has no route or points.', ko: '파일에 경로나 지점이 없습니다.' },
    });
    await expect(importTrack(new File(['{ broken'], 'broken.geojson'))).rejects.toThrow(/GeoJSON/);
  });

  it('refuses a file too large to parse without reading it', async () => {
    const oversized = new File([new Uint8Array(25 * 1024 * 1024 + 1)], 'year.gpx');
    const readText = vi.spyOn(oversized, 'text');
    await expect(importTrack(oversized)).rejects.toMatchObject({
      messages: { en: 'This file is too large. Use a file of 25 MB or less.', ko: '파일이 너무 큽니다. 25MB 이하인 파일을 사용하세요.' },
    });
    expect(readText).not.toHaveBeenCalled();
  });
});

describe('fitWithin', () => {
  it('scales the longest edge down to the limit and keeps the proportions', () => {
    expect(fitWithin(4032, 3024, 2560)).toEqual({ width: 2560, height: 1920 });
    expect(fitWithin(3024, 4032, 2560)).toEqual({ width: 1920, height: 2560 });
  });

  it('never enlarges and never collapses an edge to nothing', () => {
    expect(fitWithin(800, 600, 2560)).toEqual({ width: 800, height: 600 });
    expect(fitWithin(12_000, 3, 512)).toEqual({ width: 512, height: 1 });
  });
});
