import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { newFilm } from '../core/defaults';
import type { Film, LngLat, TravelMode } from '../core/types';
import type { Place } from '../services/geocode';
import { routeLeg } from '../services/routing';
import { saveFilm } from '../storage/db';
import { useEditor } from './store';

const storedFilms = vi.hoisted(() => new Map<string, unknown>());

vi.mock('../services/routing', () => ({ routeLeg: vi.fn() }));
vi.mock('../storage/db', () => ({
  getFilm: async (id: string) => storedFilms.get(id),
  saveFilm: vi.fn(async (film: { id: string }) => {
    storedFilms.set(film.id, film);
  }),
  getPhoto: async () => undefined,
  savePhotos: vi.fn(async () => undefined),
}));

interface RouteRequest {
  mode: TravelMode;
  signal: AbortSignal;
  resolve: (result: { geometry: LngLat[]; fallback: boolean }) => void;
}

const requests: RouteRequest[] = [];
let testIndex = 0;

/** Places far enough apart to be flights, shifted per test so the store's session route cache never answers for another test. */
function place(name: string, longitude: number, latitude: number): Place {
  return { name, label: name, lngLat: [longitude + testIndex * 0.001, latitude] };
}

const seoul = () => place('서울', 126.98, 37.57);
const tokyo = () => place('도쿄', 139.76, 35.68);
const paris = () => place('파리', 2.35, 48.86);

const film = (): Film => useEditor.getState().film as Film;
const flushPromises = () => vi.advanceTimersByTimeAsync(0);

async function answer(request: RouteRequest, geometry: LngLat[], fallback = false): Promise<void> {
  request.resolve({ geometry, fallback });
  await flushPromises();
}

beforeEach(async () => {
  vi.useFakeTimers();
  testIndex++;
  requests.length = 0;
  vi.mocked(routeLeg).mockImplementation(
    (_from, _to, mode, signal) =>
      new Promise((resolve, reject) => {
        const abortSignal = signal as AbortSignal;
        requests.push({ mode, signal: abortSignal, resolve });
        abortSignal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      }),
  );
  const created = newFilm('테스트');
  storedFilms.set(created.id, created);
  await useEditor.getState().openFilm(created.id);
  vi.mocked(saveFilm).mockClear();
});

afterEach(() => {
  useEditor.getState().closeFilm();
  vi.useRealTimers();
});

describe('legs', () => {
  it('keeps the routed leg whose endpoints survive a reorder and requests only the new pair', async () => {
    const { addPlace, moveStop } = useEditor.getState();
    addPlace(seoul());
    addPlace(tokyo());
    addPlace(paris());
    await answer(requests[0], [[126.98, 37.57], [139.76, 35.68]]);
    await answer(requests[1], [[139.76, 35.68], [2.35, 48.86]]);
    const [seoulToTokyo] = film().legs;
    expect(film().legs.map((leg) => leg.status)).toEqual(['ok', 'ok']);

    moveStop(2, 0);

    expect(film().stops.map((stop) => stop.name)).toEqual(['파리', '서울', '도쿄']);
    expect(film().legs[1]).toBe(seoulToTokyo);
    expect(film().legs[0]).toMatchObject({ from: film().stops[0].id, to: film().stops[1].id, status: 'pending', geometry: [] });
    expect(requests).toHaveLength(3);
  });

  it('routes at most three legs at a time and starts the next when one finishes', async () => {
    const { addPlace } = useEditor.getState();
    for (let index = 0; index < 6; index++) addPlace(place(`장소 ${index}`, index * 20, 10));
    expect(requests).toHaveLength(3);

    await answer(requests[0], [[0, 10], [20, 10]]);

    expect(requests).toHaveLength(4);
    expect(film().legs.map((leg) => leg.status)).toEqual(['ok', 'pending', 'pending', 'pending', 'pending']);
  });

  it('aborts the request and drops its late answer when the leg changes mode', async () => {
    const { addPlace, updateLeg } = useEditor.getState();
    addPlace(seoul());
    addPlace(tokyo());
    const [flight] = requests;

    updateLeg(0, { mode: 'sea' });

    expect(flight.signal.aborted).toBe(true);
    expect(film().legs[0]).toMatchObject({ mode: 'sea', vehicle: 'boat', status: 'pending' });
    await answer(flight, [[1, 1], [2, 2]]);
    expect(film().legs[0].status).toBe('pending');

    const sailed: LngLat[] = [[126.98, 37.57], [133, 36], [139.76, 35.68]];
    await answer(requests[1], sailed);
    expect(film().legs[0]).toMatchObject({ mode: 'sea', status: 'ok', geometry: sailed });
  });

  it('marks a straight-line fallback as routed and explains it per leg', async () => {
    const { addPlace } = useEditor.getState();
    addPlace(seoul());
    addPlace(tokyo());

    await answer(requests[0], [[126.98, 37.57], [139.76, 35.68]], true);

    const [leg] = film().legs;
    expect(leg.status).toBe('ok');
    expect(useEditor.getState().legNotices[leg.id]).toBeTruthy();
  });
});

describe('history', () => {
  it('turns a burst of same-kind edits into one undo step, and a later edit into another', () => {
    const { setSettings, undo } = useEditor.getState();
    const original = film().settings.lineWidth;
    setSettings({ lineWidth: original + 1 });
    vi.advanceTimersByTime(150);
    setSettings({ lineWidth: original + 2 });
    vi.advanceTimersByTime(150);
    setSettings({ lineWidth: original + 3 });
    vi.advanceTimersByTime(450);
    setSettings({ lineWidth: original + 4 });

    undo();
    expect(film().settings.lineWidth).toBe(original + 3);
    undo();
    expect(film().settings.lineWidth).toBe(original);
    expect(useEditor.getState()).toMatchObject({ canUndo: false, canRedo: true });
  });

  it('never makes a routing result an undo step, and keeps it across undo and redo', async () => {
    const { addPlace, undo, redo } = useEditor.getState();
    addPlace(seoul());
    addPlace(tokyo());
    const routed: LngLat[] = [[126.98, 37.57], [133, 40], [139.76, 35.68]];
    await answer(requests[0], routed);

    undo();
    expect(film().stops).toHaveLength(1);
    redo();

    expect(film().legs[0]).toMatchObject({ status: 'ok', geometry: routed });
    expect(requests).toHaveLength(1);
    undo();
    undo();
    expect(film().stops).toHaveLength(0);
    expect(useEditor.getState().canUndo).toBe(false);
  });

  it('routes again a leg that comes back through undo before its route had arrived', async () => {
    const { addPlace, removeStop, undo } = useEditor.getState();
    addPlace(seoul());
    addPlace(tokyo());
    removeStop(1);
    expect(requests[0].signal.aborted).toBe(true);

    undo();

    expect(film().legs[0].status).toBe('pending');
    expect(requests).toHaveLength(2);
    await answer(requests[1], [[126.98, 37.57], [139.76, 35.68]]);
    expect(film().legs[0].status).toBe('ok');
  });
});

describe('autosave', () => {
  it('writes once, 500 ms after the last edit of a burst', () => {
    const { rename } = useEditor.getState();
    rename('가');
    vi.advanceTimersByTime(300);
    rename('가을');
    vi.advanceTimersByTime(499);
    expect(saveFilm).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);

    expect(saveFilm).toHaveBeenCalledTimes(1);
    expect(vi.mocked(saveFilm).mock.calls[0][0].name).toBe('가을');
  });

  it('saves pending edits immediately when the film is closed', () => {
    useEditor.getState().rename('닫기 전');

    useEditor.getState().closeFilm();

    expect(saveFilm).toHaveBeenCalledTimes(1);
    expect(vi.mocked(saveFilm).mock.calls[0][0].name).toBe('닫기 전');
  });
});
