import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, newFilm, untitledFilmName } from '../../core/defaults';
import type { Film, Leg, LngLat, Stop } from '../../core/types';
import { decodeFilmLink, encodeFilmLink, encodeFilmLinkUncompressed, FilmLinkError } from './filmLink';

function stop(id: string, name: string, lngLat: LngLat, extra: Partial<Stop> = {}): Stop {
  return { id, name, lngLat, photoIds: [], pause: null, zoom: null, ...extra };
}

function leg(from: Stop, to: Stop, extra: Partial<Leg>): Leg {
  return { id: `${from.id}-${to.id}`, from: from.id, to: to.id, mode: 'drive', vehicle: 'car', geometry: [], status: 'ok', duration: null, zoom: null, camera: 'auto', ...extra };
}

/** A wiggly path between two points, dense like a routed road or a long hand drawing. */
function winding(from: LngLat, to: LngLat, points: number): LngLat[] {
  const path: LngLat[] = [];
  for (let index = 0; index < points; index++) {
    const progress = index / (points - 1);
    const sway = index === 0 || index === points - 1 ? 0 : Math.sin(index * 0.7) * 0.05;
    path.push([from[0] + (to[0] - from[0]) * progress + sway, from[1] + (to[1] - from[1]) * progress - sway]);
  }
  return path;
}

function trip(): Film {
  const seoul = stop('a', '서울', [126.9779692, 37.566535], { countryCode: 'KR', countryName: '대한민국', photoIds: ['photo-1'] });
  const busan = stop('b', '부산', [129.0756416, 35.1795543], { countryCode: 'KR', caption: '해운대에서 하루', pause: 4, zoom: 11.5 });
  const fukuoka = stop('c', '후쿠오카', [130.4016888, 33.5901838], { countryCode: 'JP' });
  return {
    ...newFilm(),
    name: '서울 → 후쿠오카 외 1곳',
    stops: [seoul, busan, fukuoka],
    legs: [
      leg(seoul, busan, { mode: 'train', vehicle: 'train', geometry: winding(seoul.lngLat, busan.lngLat, 3000), duration: 6, zoom: 8, camera: 'follow' }),
      leg(busan, fukuoka, { mode: 'sea', vehicle: 'balloon', geometry: winding(busan.lngLat, fukuoka.lngLat, 900), drawn: true }),
    ],
    settings: { ...DEFAULT_SETTINGS, title: '규슈 여행', aspect: '9:16', lineColor: '#22aaff', pace: 1.5, countryFill: false, audioId: 'audio-1', logoId: 'logo-1' },
  };
}

describe('film link', () => {
  it('carries the route, timing and look of a film through a URL-safe payload into a new film', async () => {
    const original = trip();

    const payload = await encodeFilmLink(original);
    const restored = await decodeFilmLink(payload);

    expect(payload).toMatch(/^[\w-]+$/);
    expect(restored.id).not.toBe(original.id);
    expect(restored).toMatchObject({ name: original.name, autoName: true, pinned: false, archived: false });
    expect(restored.stops.map((restoredStop) => restoredStop.name)).toEqual(['서울', '부산', '후쿠오카']);
    restored.stops.forEach((restoredStop, index) => {
      expect(restoredStop.lngLat[0]).toBeCloseTo(original.stops[index].lngLat[0], 4);
      expect(restoredStop.lngLat[1]).toBeCloseTo(original.stops[index].lngLat[1], 4);
      expect(restoredStop.photoIds).toEqual([]);
    });
    expect(restored.stops[0]).toMatchObject({ countryCode: 'KR', countryName: '대한민국', pause: null, zoom: null });
    expect(restored.stops[1]).toMatchObject({ caption: '해운대에서 하루', pause: 4, zoom: 11.5 });
    expect(restored.settings).toEqual({ ...original.settings, audioId: null, logoId: null });
  });

  it('leaves routed legs to be routed again and keeps a hand-drawn leg within 200 points, anchored to its stops', async () => {
    const original = trip();

    const restored = await decodeFilmLink(await encodeFilmLink(original));

    const [routed, drawn] = restored.legs;
    const [seoul, busan, fukuoka] = restored.stops;
    expect(routed).toMatchObject({ from: seoul.id, to: busan.id, mode: 'train', vehicle: 'train', status: 'pending', geometry: [], duration: 6, zoom: 8, camera: 'follow' });
    expect(routed.drawn).toBeUndefined();
    expect(drawn).toMatchObject({ from: busan.id, to: fukuoka.id, mode: 'sea', vehicle: 'balloon', status: 'ok', drawn: true, duration: null, camera: 'auto' });
    expect(drawn.geometry.length).toBeGreaterThan(50);
    expect(drawn.geometry.length).toBeLessThanOrEqual(200);
    expect(drawn.geometry[0]).toEqual(busan.lngLat);
    expect(drawn.geometry.at(-1)).toEqual(fukuoka.lngLat);
    // Every kept point lies on the original drawing, within the rounding of the link's coordinates.
    for (const [longitude, latitude] of drawn.geometry) {
      const nearest = Math.min(...original.legs[1].geometry.map((point) => Math.hypot(point[0] - longitude, point[1] - latitude)));
      expect(nearest).toBeLessThan(3e-5);
    }
  });

  it('carries the via points of a routed leg, so the route goes through them again', async () => {
    const original = trip();
    const via: LngLat[] = [[128.8961, 37.7519], [129.3114, 35.5384]];
    original.legs[0] = { ...original.legs[0], via };

    const restored = await decodeFilmLink(await encodeFilmLink(original));

    expect(restored.legs[0]).toMatchObject({ status: 'pending', geometry: [] });
    expect(restored.legs[0].via).toHaveLength(2);
    restored.legs[0].via?.forEach((point, index) => {
      expect(point[0]).toBeCloseTo(via[index][0], 4);
      expect(point[1]).toBeCloseTo(via[index][1], 4);
    });
    expect(restored.legs[1].via).toBeUndefined();
  });

  it('stays short enough to paste into a chat, however long the routed roads are', async () => {
    const original = trip();
    original.legs[1] = leg(original.stops[1], original.stops[2], { mode: 'sea', vehicle: 'boat', geometry: winding(original.stops[1].lngLat, original.stops[2].lngLat, 3000) });

    expect((await encodeFilmLink(original)).length).toBeLessThan(500);
  });

  it('restores the same film from the uncompressed form a tap gets when it cannot wait for the compressor', async () => {
    const original = trip();
    // Ids are new on every decode, so the two films are compared without them.
    const content = (film: Film) => ({
      name: film.name,
      settings: film.settings,
      stops: film.stops.map(({ id: _id, ...stop }) => stop),
      legs: film.legs.map(({ id: _id, from: _from, to: _to, ...leg }) => leg),
    });

    const immediate = await decodeFilmLink(encodeFilmLinkUncompressed(original));

    expect(content(immediate)).toEqual(content(await decodeFilmLink(await encodeFilmLink(original))));
    expect(immediate.stops).toHaveLength(3);
  });

  it('opens a link that picked up punctuation at its end', async () => {
    const payload = await encodeFilmLink(trip());

    expect((await decodeFilmLink(`${payload}).`)).stops).toHaveLength(3);
  });

  it('refuses a cut-off or foreign link with a message for the user', async () => {
    const payload = await encodeFilmLink(trip());

    for (const broken of [payload.slice(0, payload.length / 2), 'hello', `1${payload.slice(1).split('').reverse().join('')}`]) {
      const failure = await decodeFilmLink(broken).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(FilmLinkError);
      expect((failure as FilmLinkError).message).not.toBe('');
    }
  });

  it('ignores settings and leg values a link has no business setting', async () => {
    const crafted = { v: 1, n: '', s: [{ n: 'A', p: [100000, 200000] }, { n: 'B', p: [300000, 400000] }], l: [{ m: 'teleport', v: 'rocket', g: [1, 2, 3] }], o: { style: 'hacked', lineWidth: 9000, audioId: 'x', lineColor: 'url(evil)', fps: 60 } };
    const payload = `0${btoa(JSON.stringify(crafted)).replace(/=+$/, '')}`;

    const film = await decodeFilmLink(payload);

    expect(film).toMatchObject({ name: untitledFilmName(), autoName: true });
    expect(film.settings).toEqual({ ...DEFAULT_SETTINGS, lineWidth: 12, fps: 60 });
    expect(film.legs[0]).toMatchObject({ mode: 'train', vehicle: 'train', status: 'pending', geometry: [] });
  });
});
