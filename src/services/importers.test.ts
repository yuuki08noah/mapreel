import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { importTrack } from './importers';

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
    await expect(importTrack(new File(['{ "type": "FeatureCollection", "features": [] }'], 'empty.geojson'))).rejects.toThrow('파일에 경로나 지점이 없습니다.');
    await expect(importTrack(new File(['{ broken'], 'broken.geojson'))).rejects.toThrow(/GeoJSON/);
  });
});
