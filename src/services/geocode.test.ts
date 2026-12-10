import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reverseGeocode, searchPlaces } from './geocode';

const fetchMock = vi.fn<typeof fetch>();
// The Nominatim queue remembers when it last started a request: every test gets a later hour, so it starts idle.
let testClock = Date.UTC(2026, 0, 1);
const json = (body: unknown): Response => new Response(JSON.stringify(body));
const requestedUrl = (call: number): URL => new URL(String(fetchMock.mock.calls[call][0]));

/** Runs the Nominatim queue's timers until the result is in. */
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

const PHOTON_EIFFEL = {
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      properties: { osm_key: 'man_made', osm_value: 'tower', type: 'house', name: 'Eiffel Tower', city: 'Paris', state: 'Île-de-France', country: 'France', countrycode: 'FR' },
      geometry: { type: 'Point', coordinates: [2.2945006, 48.8582599] },
    },
    {
      type: 'Feature',
      properties: { osm_key: 'tourism', osm_value: 'attraction', type: 'house', name: 'Eiffel Tower', city: 'Paris', state: 'Île-de-France', country: 'France', countrycode: 'FR' },
      geometry: { type: 'Point', coordinates: [2.2944, 48.8583] },
    },
    {
      type: 'Feature',
      properties: { osm_key: 'place', osm_value: 'city', type: 'city', name: 'Paris', state: 'Île-de-France', country: 'France', countrycode: 'fr' },
      geometry: { type: 'Point', coordinates: [2.3483915, 48.8534951] },
    },
    {
      type: 'Feature',
      properties: { osm_key: 'building', osm_value: 'yes', type: 'house', street: 'Avenue Anatole France', housenumber: '5', city: 'Paris', country: 'France', countrycode: 'FR' },
      geometry: { type: 'Point', coordinates: [2.2955, 48.8576] },
    },
  ],
};

const NOMINATIM_GYEONGBOKGUNG = [
  {
    lat: '37.5797540',
    lon: '126.9766818',
    category: 'historic',
    type: 'castle',
    addresstype: 'historic',
    name: '경복궁',
    display_name: '경복궁, 청와대로, 궁정동, 청운효자동, 종로구, 서울특별시, 03054, 대한민국',
    address: { historic: '경복궁', road: '청와대로', suburb: '청운효자동', borough: '종로구', city: '서울특별시', country: '대한민국', country_code: 'kr' },
  },
];

const NOMINATIM_REVERSE = {
  lat: '37.5849757',
  lon: '126.9684832',
  category: 'boundary',
  type: 'administrative',
  addresstype: 'suburb',
  name: '청운효자동',
  display_name: '청운효자동, 종로구, 서울특별시, 대한민국',
  address: { suburb: '청운효자동', borough: '종로구', city: '서울특별시', country: '대한민국', country_code: 'kr' },
};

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

describe('searchPlaces', () => {
  it('searches Photon in English for a Latin query and normalises the results', async () => {
    fetchMock.mockResolvedValue(json(PHOTON_EIFFEL));

    const places = await searchPlaces('  Eiffel   Tower ', { near: [2.3522, 48.8566] });

    const url = requestedUrl(0);
    expect(url.origin + url.pathname).toBe('https://photon.komoot.io/api/');
    expect(Object.fromEntries(url.searchParams)).toEqual({ q: 'Eiffel Tower', limit: '8', lang: 'en', lat: '48.9', lon: '2.4' });
    expect(places).toEqual([
      { name: 'Eiffel Tower', label: 'Eiffel Tower, Paris, Île-de-France, France', lngLat: [2.2945006, 48.8582599], countryCode: 'FR', countryName: 'France', kind: 'tower', locality: 'Paris' },
      { name: 'Paris', label: 'Paris, Île-de-France, France', lngLat: [2.3483915, 48.8534951], countryCode: 'FR', countryName: 'France', kind: 'city', locality: undefined },
      { name: 'Avenue Anatole France 5', label: 'Avenue Anatole France 5, Paris, France', lngLat: [2.2955, 48.8576], countryCode: 'FR', countryName: 'France', kind: 'house', locality: 'Paris' },
    ]);
  });

  it('searches Nominatim in Korean when the query contains Hangul', async () => {
    fetchMock.mockResolvedValue(json(NOMINATIM_GYEONGBOKGUNG));

    const places = await settled(searchPlaces('경복궁'));

    const url = requestedUrl(0);
    expect(url.origin + url.pathname).toBe('https://nominatim.openstreetmap.org/search');
    expect(Object.fromEntries(url.searchParams)).toEqual({ format: 'jsonv2', 'accept-language': 'ko', addressdetails: '1', limit: '8', q: '경복궁' });
    expect(places).toEqual([
      { name: '경복궁', label: '경복궁, 서울특별시, 대한민국', lngLat: [126.9766818, 37.579754], countryCode: 'KR', countryName: '대한민국', kind: 'castle', locality: '서울특별시' },
    ]);
  });

  it('uses Nominatim for a Latin query when Korean results are requested', async () => {
    fetchMock.mockResolvedValue(json([]));
    await settled(searchPlaces('Tokyo', { lang: 'ko' }));
    expect(requestedUrl(0).host).toBe('nominatim.openstreetmap.org');
    expect(requestedUrl(0).searchParams.get('accept-language')).toBe('ko');
  });

  it('answers a repeated query from its cache and skips blank queries', async () => {
    fetchMock.mockImplementation(async () => json(PHOTON_EIFFEL));
    const first = await searchPlaces('Louvre');
    const second = await searchPlaces(' louvre ');
    expect(await searchPlaces('   ')).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(second).toBe(first);
  });

  it('sends Nominatim at most one request per second', async () => {
    fetchMock.mockImplementation(async () => json([]));
    const both = Promise.all([searchPlaces('서울'), searchPlaces('부산'), reverseGeocode([129.07, 35.18])]);
    await vi.advanceTimersByTimeAsync(900);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    await both;
  });

  it('rejects when aborted while waiting for its turn, and never sends that request', async () => {
    fetchMock.mockImplementation(async () => json([]));
    const controller = new AbortController();
    const first = searchPlaces('대전');
    const outcome = expect(searchPlaces('대구', { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    controller.abort();
    await outcome;
    await settled(first);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await expect(searchPlaces('Lisbon', { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('rejects when the service fails', async () => {
    fetchMock.mockResolvedValue(new Response('busy', { status: 503 }));
    await expect(searchPlaces('Madrid')).rejects.toThrow(/503/);
  });
});

describe('reverseGeocode', () => {
  it('asks Nominatim at city level in Korean and reports the queried coordinate', async () => {
    fetchMock.mockResolvedValue(json(NOMINATIM_REVERSE));

    const place = await settled(reverseGeocode([126.977, 37.5796]));

    const url = requestedUrl(0);
    expect(url.origin + url.pathname).toBe('https://nominatim.openstreetmap.org/reverse');
    expect(Object.fromEntries(url.searchParams)).toEqual({ format: 'jsonv2', lat: '37.57960', lon: '126.97700', zoom: '10', 'accept-language': 'ko', addressdetails: '1' });
    expect(place).toEqual({
      name: '청운효자동',
      label: '청운효자동, 서울특별시, 대한민국',
      lngLat: [126.977, 37.5796],
      countryCode: 'KR',
      countryName: '대한민국',
      kind: 'suburb',
      locality: '서울특별시',
    });
  });

  it('shares a cache entry between coordinates that agree to four decimals, per language', async () => {
    fetchMock.mockImplementation(async () => json(NOMINATIM_REVERSE));
    await settled(reverseGeocode([127.10001, 37.40001]));
    const nearby = await settled(reverseGeocode([127.10004, 37.40004]));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(nearby?.lngLat).toEqual([127.10004, 37.40004]);

    await settled(reverseGeocode([127.10001, 37.40001], { lang: 'en' }));
    expect(requestedUrl(1).searchParams.get('accept-language')).toBe('en');
  });

  it('resolves null where there is nothing to name and wraps longitudes past 180', async () => {
    fetchMock.mockResolvedValue(json({ error: 'Unable to geocode' }));
    expect(await settled(reverseGeocode([190, 30]))).toBeNull();
    expect(requestedUrl(0).searchParams.get('lon')).toBe('-170.00000');
  });
});
