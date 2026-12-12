import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { preloadGazetteer, searchLocalPlaces } from './gazetteer';
import { classifyHub, mergePlaces, reverseGeocode, searchPlaces, type Place } from './geocode';

const fetchMock = vi.fn<typeof fetch>();
// The Nominatim queue remembers when it last started a request: every test gets a later hour, so it starts idle.
let testClock = Date.UTC(2026, 0, 1);
const json = (body: unknown): Response => new Response(JSON.stringify(body));
const requestedUrl = (call: number): URL => new URL(String(fetchMock.mock.calls[call][0]));
const requestsTo = (host: string): URL[] => fetchMock.mock.calls.map(([input]) => new URL(String(input))).filter((url) => url.host === host);
const PHOTON = 'photon.komoot.io';
const NOMINATIM = 'nominatim.openstreetmap.org';

/** Answers each service with its own body; a function builds the body from the request. */
function answer(bodies: { photon?: unknown; nominatim?: unknown }): void {
  fetchMock.mockImplementation(async (input) => {
    const url = new URL(String(input));
    const body = url.host === PHOTON ? bodies.photon : bodies.nominatim;
    if (body instanceof Error) throw body;
    return json(typeof body === 'function' ? (body as (url: URL) => unknown)(url) : (body ?? []));
  });
}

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
    place_rank: 30,
    importance: 0.52,
    name: '경복궁',
    display_name: '경복궁, 청와대로, 궁정동, 청운효자동, 종로구, 서울특별시, 03054, 대한민국',
    address: { historic: '경복궁', road: '청와대로', suburb: '청운효자동', borough: '종로구', city: '서울특별시', country: '대한민국', country_code: 'kr' },
  },
];

const PHOTON_GYEONGBOK = {
  features: [
    { properties: { osm_value: 'restaurant', type: 'house', name: '경복', city: '서울특별시', country: '대한민국', countrycode: 'KR' }, geometry: { coordinates: [127.041, 37.508] } },
    { properties: { osm_value: 'castle', type: 'house', name: '경복궁', city: '서울특별시', country: '대한민국', countrycode: 'KR' }, geometry: { coordinates: [126.977, 37.5796] } },
    { properties: { osm_value: 'station', type: 'house', name: '경복궁', city: '서울특별시', country: '대한민국', countrycode: 'KR' }, geometry: { coordinates: [126.974, 37.576] } },
  ],
};

const photonNamed = (url: URL): unknown => ({
  features: [{ properties: { osm_value: 'attraction', type: 'house', name: `${url.searchParams.get('q')} 광장`, country: '대한민국', countrycode: 'KR' }, geometry: { coordinates: [127, 37.5] } }],
});
const nominatimNamed = (url: URL): unknown => [{ lat: '37.6', lon: '127.1', name: `${url.searchParams.get('q')} 타워`, type: 'tower', place_rank: 30, address: { country: '대한민국', country_code: 'kr' } }];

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

beforeAll(async () => {
  await preloadGazetteer();
});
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

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const url = requestedUrl(0);
    expect(url.origin + url.pathname).toBe('https://photon.komoot.io/api/');
    expect(Object.fromEntries(url.searchParams)).toEqual({ q: 'Eiffel Tower', limit: '8', lang: 'en', lat: '48.9', lon: '2.4' });
    expect(places).toEqual([
      { name: 'Eiffel Tower', label: 'Eiffel Tower, Paris, Île-de-France, France', lngLat: [2.2945006, 48.8582599], countryCode: 'FR', countryName: 'France', kind: 'tower', locality: 'Paris', source: 'remote', importance: 2 },
      { name: 'Paris', label: 'Paris, Île-de-France, France', lngLat: [2.3483915, 48.8534951], countryCode: 'FR', countryName: 'France', kind: 'city', locality: undefined, source: 'remote', importance: 6 },
      { name: 'Avenue Anatole France 5', label: 'Avenue Anatole France 5, Paris, France', lngLat: [2.2955, 48.8576], countryCode: 'FR', countryName: 'France', kind: 'house', locality: 'Paris', source: 'remote', importance: 2 },
    ]);
  });

  it('asks Photon and Nominatim together for a Korean query and merges their answers', async () => {
    answer({ photon: PHOTON_GYEONGBOK, nominatim: NOMINATIM_GYEONGBOKGUNG });

    const places = await settled(searchPlaces('경복궁', { near: [126.98, 37.57], lang: 'ko' }));

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(Object.fromEntries(requestsTo(PHOTON)[0].searchParams)).toEqual({ q: '경복궁', limit: '8', lang: 'default', lat: '37.6', lon: '127' });
    const nominatim = requestsTo(NOMINATIM)[0];
    expect(nominatim.pathname).toBe('/search');
    expect(Object.fromEntries(nominatim.searchParams)).toEqual({ format: 'jsonv2', 'accept-language': 'ko', addressdetails: '1', limit: '8', q: '경복궁' });
    // The palace comes from both services and is listed once; the station of the same name 400 m away is another place.
    expect(places.map((place) => `${place.name}/${place.kind}`)).toEqual(['경복/restaurant', '경복궁/castle', '경복궁/station']);
    expect(places[1]).toEqual({ name: '경복궁', label: '경복궁, 서울특별시, 대한민국', lngLat: [126.977, 37.5796], countryCode: 'KR', countryName: '대한민국', kind: 'castle', locality: '서울특별시', source: 'remote', importance: 2 });
  });

  it('names the results of a Korean query in English unless Korean is asked for', async () => {
    answer({ photon: photonNamed, nominatim: nominatimNamed });
    await settled(searchPlaces('도쿄 타워'));
    expect(requestsTo(PHOTON)[0].searchParams.get('lang')).toBe('en');
    expect(requestsTo(NOMINATIM)[0].searchParams.get('accept-language')).toBe('en');

    // Photon has no Korean: a Latin query is looked up in English in Korean mode too.
    await settled(searchPlaces('Tokyo Tower', { lang: 'ko' }));
    expect(requestsTo(PHOTON)[1].searchParams.get('lang')).toBe('en');
    expect(requestsTo(NOMINATIM)).toHaveLength(1);
  });

  it('describes Nominatim results with their source and an importance on the common scale', async () => {
    answer({
      nominatim: [
        NOMINATIM_GYEONGBOKGUNG[0],
        { lat: '35.68', lon: '139.76', name: '도쿄도', type: 'administrative', addresstype: 'province', place_rank: 8, importance: 0.82, address: { province: '도쿄도', country: '일본', country_code: 'jp' } },
        { lat: '35.84', lon: '129.21', name: '경주시', type: 'administrative', addresstype: 'city', place_rank: 16, importance: 0.5, address: { city: '경주시', country: '대한민국', country_code: 'kr' } },
      ],
    });
    const places = await settled(searchPlaces('경주 여행'));
    expect(places[0]).toEqual({ name: '경복궁', label: '경복궁, 서울특별시, 대한민국', lngLat: [126.9766818, 37.579754], countryCode: 'KR', countryName: '대한민국', kind: 'castle', locality: '서울특별시', source: 'remote', importance: 2 });
    expect(places.map((place) => [place.kind, place.importance])).toEqual([['castle', 2], ['province', 6.5], ['city', 5.75]]);
  });

  it('hands over the first answer while the other service is still out, and only appends to it', async () => {
    let releasePhoton = (): void => {};
    fetchMock.mockImplementation(async (input) => {
      const url = new URL(String(input));
      if (url.host === NOMINATIM) return json(Array.from({ length: 6 }, (_, index) => ({ lat: String(35 + index), lon: '129', name: `해운대 ${index}`, type: 'beach', place_rank: 30 })));
      await new Promise<void>((resolve) => (releasePhoton = resolve));
      return json({ features: Array.from({ length: 6 }, (_, index) => ({ properties: { name: `해운대역 ${index}`, type: 'house' }, geometry: { coordinates: [129, 36 + index] } })) });
    });
    const partial: Place[][] = [];

    const pending = searchPlaces('해운대', { onPartial: (places) => partial.push(places) });
    await vi.advanceTimersByTimeAsync(0);
    expect(partial).toHaveLength(1);
    expect(partial[0].map((place) => place.name)).toEqual(['해운대 0', '해운대 1', '해운대 2', '해운대 3']);
    releasePhoton();
    const places = await pending;

    expect(partial).toHaveLength(1);
    expect(places.slice(0, 4)).toEqual(partial[0]);
    expect(places.map((place) => place.name)).toEqual([
      '해운대 0', '해운대 1', '해운대 2', '해운대 3',
      '해운대역 0', '해운대역 1', '해운대역 2', '해운대역 3',
      '해운대 4', '해운대 5', '해운대역 4', '해운대역 5',
    ]);
    expect(await searchPlaces('해운대')).toBe(places);
  });

  it('keeps single syllables away from Nominatim and never sends jamo of an unfinished syllable', async () => {
    answer({ photon: photonNamed, nominatim: nominatimNamed });

    expect((await settled(searchPlaces('제'))).map((place) => place.name)).toEqual(['제 광장']);
    expect(requestsTo(NOMINATIM)).toHaveLength(0);

    expect((await settled(searchPlaces('경복ㄱ'))).map((place) => place.name)).toEqual(['경복 광장', '경복 타워']);
    expect(requestsTo(PHOTON)[1].searchParams.get('q')).toBe('경복');
    expect(requestsTo(NOMINATIM)[0].searchParams.get('q')).toBe('경복');

    fetchMock.mockClear();
    expect(await searchPlaces('ㄷㅋ')).toEqual([]);
    expect(await settled(searchPlaces('경복'))).toHaveLength(2);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('skips the Nominatim request of a typed query that a newer one overtakes, instead of queueing it', async () => {
    answer({ photon: photonNamed, nominatim: nominatimNamed });

    const first = searchPlaces('서울');
    const second = searchPlaces('서울숲');
    const third = searchPlaces('서울숲 공원');
    await vi.advanceTimersByTimeAsync(0);
    // The overtaken query is answered at once with what Photon found; nobody waits for its turn.
    expect((await second).map((place) => place.name)).toEqual(['서울숲 광장']);
    expect(requestsTo(NOMINATIM).map((url) => url.searchParams.get('q'))).toEqual(['서울']);

    await vi.advanceTimersByTimeAsync(1000);
    expect(requestsTo(NOMINATIM).map((url) => url.searchParams.get('q'))).toEqual(['서울', '서울숲 공원']);
    expect((await first).map((place) => place.name)).toEqual(['서울 광장', '서울 타워']);
    expect((await third).map((place) => place.name)).toEqual(['서울숲 공원 광장', '서울숲 공원 타워']);
    expect(requestsTo(PHOTON)).toHaveLength(3);

    // The skipped answer was not kept as complete: asking again reaches Nominatim.
    expect((await settled(searchPlaces('서울숲'))).map((place) => place.name)).toEqual(['서울숲 광장', '서울숲 타워']);
    expect(requestsTo(PHOTON)).toHaveLength(3);
  });

  it('cancels a Nominatim request already on the wire when a newer typed query arrives', async () => {
    const nominatimQueries: string[] = [];
    fetchMock.mockImplementation(async (input, init) => {
      const url = new URL(String(input));
      if (url.host === PHOTON) return json(photonNamed(url));
      nominatimQueries.push(url.searchParams.get('q') ?? '');
      // The first request never answers on its own: only its cancellation ends it.
      if (nominatimQueries.length === 1) {
        return new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal?.reason)));
      }
      return json(nominatimNamed(url));
    });

    const stalled = searchPlaces('광화문');
    await vi.advanceTimersByTimeAsync(300);
    const newer = searchPlaces('광화문 광장');
    await vi.advanceTimersByTimeAsync(0);
    expect((await stalled).map((place) => place.name)).toEqual(['광화문 광장']);
    expect(nominatimQueries).toEqual(['광화문']);

    // One request per second still holds: the newer one leaves a second after the cancelled one left.
    await vi.advanceTimersByTimeAsync(600);
    expect(nominatimQueries).toEqual(['광화문']);
    await vi.advanceTimersByTimeAsync(100);
    expect(nominatimQueries).toEqual(['광화문', '광화문 광장']);
    expect((await newer).map((place) => place.name)).toEqual(['광화문 광장 광장', '광화문 광장 타워']);
  });

  it('answers with one service when the other fails, and rejects when both do', async () => {
    answer({ photon: new Error('offline'), nominatim: NOMINATIM_GYEONGBOKGUNG });
    expect((await settled(searchPlaces('경복궁'))).map((place) => place.name)).toEqual(['경복궁']);

    answer({ photon: PHOTON_GYEONGBOK, nominatim: new Error('offline') });
    expect(await settled(searchPlaces('경복궁 근처'))).toHaveLength(3);

    answer({ photon: new Error('photon offline'), nominatim: new Error('nominatim offline') });
    await expect(settled(searchPlaces('창덕궁'))).rejects.toThrow('photon offline');
  });

  it('answers a repeated query from its cache and skips blank queries', async () => {
    fetchMock.mockImplementation(async () => json(PHOTON_EIFFEL));
    const first = await searchPlaces('Louvre');
    const second = await searchPlaces(' louvre ');
    expect(await searchPlaces('   ')).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(second).toBe(first);
  });

  it('sends Nominatim at most one request per second, shared by search and reverse', async () => {
    answer({ photon: { features: [] }, nominatim: [] });
    const all = Promise.all([searchPlaces('서울역'), reverseGeocode([129.07, 35.18]), reverseGeocode([126.7, 37.45])]);
    await vi.advanceTimersByTimeAsync(900);
    expect(requestsTo(NOMINATIM)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(requestsTo(NOMINATIM)).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(requestsTo(NOMINATIM)).toHaveLength(3);
    await all;
  });

  it('rejects when aborted while waiting for its turn, and never sends that request', async () => {
    fetchMock.mockImplementation(async () => json([]));
    const controller = new AbortController();
    const first = reverseGeocode([127.38, 36.35]);
    const outcome = expect(reverseGeocode([128.6, 35.87], { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    controller.abort();
    await outcome;
    await settled(first);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await expect(searchPlaces('Lisbon', { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('rejects a Korean query aborted while its answers are out', async () => {
    answer({ photon: photonNamed, nominatim: nominatimNamed });
    const controller = new AbortController();
    const onPartial = vi.fn();
    const outcome = expect(searchPlaces('광안리', { signal: controller.signal, onPartial })).rejects.toMatchObject({ name: 'AbortError' });
    controller.abort();
    await vi.advanceTimersByTimeAsync(5000);
    await outcome;
    expect(onPartial).not.toHaveBeenCalled();
  });

  it('marks the airports and ports among remote results by their tags and names', async () => {
    answer({
      photon: {
        features: [
          { properties: { osm_key: 'amenity', osm_value: 'ferry_terminal', type: 'house', name: '부산항국제여객터미널', city: '부산광역시', country: '대한민국', countrycode: 'KR' }, geometry: { coordinates: [129.049, 35.1175] } },
          { properties: { osm_key: 'aeroway', osm_value: 'aerodrome', type: 'house', name: '김해국제공항', city: '부산광역시', country: '대한민국', countrycode: 'KR' }, geometry: { coordinates: [128.948, 35.179] } },
          { properties: { osm_key: 'place', osm_value: 'suburb', type: 'district', name: '공항동', city: '서울특별시', country: '대한민국', countrycode: 'KR' }, geometry: { coordinates: [126.81, 37.56] } },
        ],
      },
      nominatim: [
        { lat: '33.5203', lon: '126.5361', name: '제주항', category: 'landuse', type: 'harbour', place_rank: 30, address: { country: '대한민국', country_code: 'kr' } },
        { lat: '35.1', lon: '129.04', name: '부산 연안부두', category: 'building', type: 'yes', place_rank: 30, address: { country: '대한민국', country_code: 'kr' } },
      ],
    });
    const places = await settled(searchPlaces('부산 항구'));
    expect(Object.fromEntries(places.map((place) => [place.name, place.hub]))).toEqual({
      부산항국제여객터미널: 'port',
      김해국제공항: 'airport',
      공항동: undefined,
      제주항: 'port',
      '부산 연안부두': 'port',
    });
  });

  it('rejects when the service fails', async () => {
    fetchMock.mockResolvedValue(new Response('busy', { status: 503 }));
    await expect(searchPlaces('Madrid')).rejects.toThrow(/503/);
  });
});

describe('mergePlaces', () => {
  const remote = (name: string, lngLat: [number, number], extra: Partial<Place> = {}): Place => ({ name, label: name, lngLat, source: 'remote', ...extra });

  it('lists local places first and drops remote copies of them under any of their names', () => {
    const local = searchLocalPlaces('오사카', 2, 'ko');
    expect(local.map((place) => place.name)).toEqual(['오사카', '오사카 국제공항 (ITM)']);
    const castle = remote('Osaka Castle', [135.5258, 34.6873], { importance: 2 });
    const prefecture = remote('Osaka Prefecture', [135.52, 34.69], { importance: 6.5 });
    const farNamesake = remote('Osaka', [-83.1, 36.9], { importance: 3.5 });

    const merged = mergePlaces(local, [
      remote('Osaka', [135.5014, 34.6937], { importance: 6 }),
      remote('오사카시', [135.5023, 34.6937], { importance: 6 }),
      castle,
      remote('Ōsaka', [135.45, 34.75], { importance: 6 }),
      prefecture,
      farNamesake,
      remote('오사카 국제공항', [135.4383, 34.7855], { kind: 'aerodrome', importance: 2 }),
    ]);

    expect(merged).toEqual([...local, castle, prefecture, farNamesake]);
  });

  it('drops a remote country that the local list already has, wherever the service pins it', () => {
    const local = searchLocalPlaces('일본', 1);
    expect(local[0].kind).toBe('country');
    const city = remote('일본', [127, 37.5], { kind: 'restaurant', countryCode: 'KR', importance: 2 });
    expect(mergePlaces(local, [remote('Japan', [139.2, 36.6], { kind: 'country', countryCode: 'JP', importance: 8 }), city])).toEqual([...local, city]);
  });

  it('removes the copies a service returns of one place but keeps separate spots of one name', () => {
    const paris = remote('Paris', [2.3483915, 48.8534951], { kind: 'city', importance: 6 });
    const firstCafe = remote('스타벅스', [126.9779, 37.5665], { importance: 2 });
    const secondCafe = remote('스타벅스', [126.9836, 37.5701], { importance: 2 });
    const cafeParis = remote('Paris', [2.36, 48.86], { kind: 'cafe', importance: 2 });

    const merged = mergePlaces([], [
      paris,
      remote('Paris', [2.3514616, 48.8566969], { kind: 'administrative', importance: 6 }),
      firstCafe,
      remote('스타벅스', [126.978, 37.5665], { importance: 2 }),
      secondCafe,
      cafeParis,
    ]);

    expect(merged).toEqual([paris, firstCafe, secondCafe, cafeParis]);
  });

  it('stops at the limit, local places included', () => {
    const local = searchLocalPlaces('s', 5);
    const extras = [remote('Somewhere', [1, 1]), remote('Elsewhere', [2, 2]), remote('Nowhere', [3, 3])];
    expect(mergePlaces(local, extras, 6)).toEqual([...local, extras[0]]);
    expect(mergePlaces(local, extras, 3)).toEqual(local.slice(0, 3));
    expect(mergePlaces(local, extras)).toHaveLength(8);
  });
});

describe('classifyHub', () => {
  it.each<[string, { key?: string; value?: string } | undefined, 'airport' | 'port' | undefined]>([
    ['인천국제공항', undefined, 'airport'],
    ['김포공항', undefined, 'airport'],
    ['인천국제공항 제1여객터미널', undefined, 'airport'],
    ['Incheon International Airport', undefined, 'airport'],
    ['Aeroporto di Venezia Marco Polo', undefined, 'airport'],
    ['成田国際空港', undefined, 'airport'],
    ['Gimhae International', { key: 'aeroway', value: 'aerodrome' }, 'airport'],
    ['Terminal 2', { key: 'aeroway', value: 'terminal' }, 'airport'],
    ['부산항', undefined, 'port'],
    ['부산항국제여객터미널', undefined, 'port'],
    ['목포항 연안여객선터미널', undefined, 'port'],
    ['인천 연안부두', undefined, 'port'],
    ['Busan Port', undefined, 'port'],
    ['Port of Dover', undefined, 'port'],
    ['Sanur Harbour', undefined, 'port'],
    ['Whitehall Ferry Terminal', undefined, 'port'],
    ['博多港', undefined, 'port'],
    ['Rassada Pier', { key: 'amenity', value: 'ferry_terminal' }, 'port'],
    ['Gamcheon', { key: 'industrial', value: 'port' }, 'port'],
    ['Jeju Harbor', { key: 'harbour', value: 'yes' }, 'port'],
    ['Ferry to Sylt', { key: 'seamark:type', value: 'ferry_route' }, 'port'],
    ['항주', undefined, undefined],
    ['공항동', undefined, undefined],
    ['포항', undefined, undefined],
    ['제주항공', undefined, undefined],
    ['김포공항역', undefined, undefined],
    ['공항버스터미널', undefined, undefined],
    ['香港', undefined, undefined],
    ['Portland', undefined, undefined],
    ['Porto', undefined, undefined],
    ['Newport', undefined, undefined],
    ['Port Louis', undefined, undefined],
    ['Port of Spain', { key: 'place', value: 'city' }, undefined],
    ['Coffs Harbour', { key: 'place', value: 'town' }, undefined],
    ['Incheon International Airport Terminal 1 Station', undefined, undefined],
    ['Heathrow Airport Hotel', undefined, undefined],
    ['Sydney Harbour Bridge', undefined, undefined],
    ['Airport', { key: 'highway', value: 'bus_stop' }, undefined],
    ['Seoul Air Base', { key: 'aeroway', value: 'aerodrome' }, undefined],
    ['', undefined, undefined],
  ])('%s %o → %s', (name, tags, hub) => {
    expect(classifyHub(name, tags)).toBe(hub);
  });
});

describe('reverseGeocode', () => {
  it('asks Nominatim at city level in the requested language and reports the queried coordinate', async () => {
    fetchMock.mockResolvedValue(json(NOMINATIM_REVERSE));

    const place = await settled(reverseGeocode([126.977, 37.5796], { lang: 'ko' }));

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

    expect(requestedUrl(0).searchParams.get('accept-language')).toBe('en');
    await settled(reverseGeocode([127.10001, 37.40001], { lang: 'ko' }));
    expect(requestedUrl(1).searchParams.get('accept-language')).toBe('ko');
  });

  it('resolves null where there is nothing to name and wraps longitudes past 180', async () => {
    fetchMock.mockResolvedValue(json({ error: 'Unable to geocode' }));
    expect(await settled(reverseGeocode([190, 30]))).toBeNull();
    expect(requestedUrl(0).searchParams.get('lon')).toBe('-170.00000');
  });

  it('says when the place it names is an airport or a port', async () => {
    fetchMock.mockResolvedValue(json({ lat: '35.1175', lon: '129.049', category: 'amenity', type: 'ferry_terminal', addresstype: 'amenity', name: '부산항국제여객터미널', address: { city: '부산광역시', country: '대한민국', country_code: 'kr' } }));
    expect(await settled(reverseGeocode([129.049, 35.1175], { lang: 'ko' }))).toMatchObject({ name: '부산항국제여객터미널', hub: 'port' });
  });
});
