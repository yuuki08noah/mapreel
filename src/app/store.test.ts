import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { newFilm } from '../core/defaults';
import type { Film, LngLat, PhotoRecord, TravelMode } from '../core/types';
import type { Place } from '../services/geocode';
import { routeLeg } from '../services/routing';
import { deletePhotos, saveFilm, savePhotos } from '../storage/db';
import { editorSession, saveNow, useEditor, whenSaved } from './store';

const storedFilms = vi.hoisted(() => new Map<string, unknown>());

vi.mock('../services/routing', () => ({ routeLeg: vi.fn() }));
vi.mock('../storage/db', () => ({
  getFilm: async (id: string) => storedFilms.get(id),
  saveFilm: vi.fn(),
  getPhoto: async () => undefined,
  savePhotos: vi.fn(),
  deletePhotos: vi.fn(async () => undefined),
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
const photo = (id: string): PhotoRecord => ({ id, blob: new Blob(), thumb: new Blob(), width: 4, height: 3, name: `${id}.jpg` });

async function storeFilm(saved: Film): Promise<void> {
  storedFilms.set(saved.id, saved);
}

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
  vi.mocked(saveFilm).mockImplementation(storeFilm);
  vi.mocked(savePhotos).mockImplementation(async () => undefined);
  const created = newFilm('테스트');
  storedFilms.set(created.id, created);
  await useEditor.getState().openFilm(created.id);
  vi.mocked(saveFilm).mockClear();
  vi.mocked(savePhotos).mockClear();
  vi.mocked(deletePhotos).mockClear();
});

afterEach(async () => {
  useEditor.getState().closeFilm();
  await whenSaved();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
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

describe('hand-drawn legs', () => {
  it('never routes a drawn leg: not while a route is on its way, not when a stop moves, not after reopening', async () => {
    const { addPlace, drawLeg, updateStop, rerouteLeg } = useEditor.getState();
    addPlace(seoul());
    addPlace(tokyo());
    const [from, to] = film().stops.map((stop) => stop.lngLat);
    const [flight] = requests;

    drawLeg(0, [[133, 38]]);

    expect(flight.signal.aborted).toBe(true);
    expect(film().legs[0]).toMatchObject({ drawn: true, mode: 'flight', vehicle: 'plane', status: 'ok', geometry: [from, [133, 38], to] });
    await answer(flight, [[1, 1], [2, 2]]);
    expect(film().legs[0].geometry).toEqual([from, [133, 38], to]);

    updateStop(1, { lngLat: [140.5, 36] });
    rerouteLeg(0);
    expect(film().legs[0]).toMatchObject({ drawn: true, status: 'ok', geometry: [from, [133, 38], [140.5, 36]] });

    const filmId = film().id;
    useEditor.getState().closeFilm();
    await useEditor.getState().openFilm(filmId);
    expect(film().legs[0]).toMatchObject({ drawn: true, status: 'ok' });
    expect(requests).toHaveLength(1);
  });

  it('keeps the drawing while the mode stays the same and replaces it with a route when another mode is chosen', async () => {
    const { addPlace, drawLeg, updateLeg } = useEditor.getState();
    addPlace(seoul());
    addPlace(tokyo());
    drawLeg(0, [[133, 38]]);
    const drawn = film().legs[0];

    updateLeg(0, { mode: 'flight' });
    updateLeg(0, { vehicle: 'balloon' });

    expect(film().legs[0]).toMatchObject({ drawn: true, mode: 'flight', vehicle: 'balloon', geometry: drawn.geometry });
    expect(requests).toHaveLength(1);

    updateLeg(0, { mode: 'sea' });

    expect(film().legs[0]).toMatchObject({ mode: 'sea', vehicle: 'boat', status: 'pending', geometry: [] });
    expect(film().legs[0].drawn).toBeUndefined();
    const sailed: LngLat[] = [[126.98, 37.57], [133, 36], [139.76, 35.68]];
    await answer(requests.at(-1) as RouteRequest, sailed);
    expect(film().legs[0]).toMatchObject({ status: 'ok', geometry: sailed });
  });

  it('makes a finished drawing one undo step and ends drawing mode', async () => {
    const { addPlace, startDrawing, drawLeg, undo, redo } = useEditor.getState();
    addPlace(seoul());
    addPlace(tokyo());
    const routed: LngLat[] = [[126.98, 37.57], [133, 40], [139.76, 35.68]];
    await answer(requests[0], routed);
    vi.advanceTimersByTime(1000);

    startDrawing(0);
    expect(useEditor.getState().drawingLegId).toBe(film().legs[0].id);
    drawLeg(0, [[133, 38], [136, 37]]);
    expect(useEditor.getState().drawingLegId).toBeNull();
    expect(film().legs[0].geometry).toHaveLength(4);

    undo();
    expect(film().legs[0]).toMatchObject({ mode: 'flight', status: 'ok', geometry: routed });
    expect(film().legs[0].drawn).toBeUndefined();
    expect(film().stops).toHaveLength(2);
    redo();
    expect(film().legs[0]).toMatchObject({ drawn: true, mode: 'flight' });
  });

  it('leaves drawing mode when the leg being drawn goes away', () => {
    const { addPlace, startDrawing, removeStop } = useEditor.getState();
    addPlace(seoul());
    addPlace(tokyo());
    startDrawing(0);

    removeStop(1);

    expect(useEditor.getState().drawingLegId).toBeNull();
  });
});

describe('route fallback', () => {
  it('keeps the warning and its retry after the film is reopened', async () => {
    const { addPlace } = useEditor.getState();
    addPlace(seoul());
    addPlace(tokyo());
    const line: LngLat[] = [[126.98, 37.57], [139.76, 35.68]];
    await answer(requests[0], line, true);
    const filmId = film().id;

    useEditor.getState().closeFilm();
    await useEditor.getState().openFilm(filmId);

    const [leg] = film().legs;
    expect(leg).toMatchObject({ status: 'ok', fallback: true });
    expect(useEditor.getState().legNotices[leg.id]).toBeTruthy();

    useEditor.getState().rerouteLeg(0);
    expect(requests).toHaveLength(2);
    await answer(requests[1], [[126.98, 37.57], [133, 40], [139.76, 35.68]]);
    expect(film().legs[0].fallback).toBeUndefined();
    expect(useEditor.getState().legNotices).toEqual({});
  });
});

describe('stop photos', () => {
  it('adds, reorders and removes photos on a stop, one undo step each, without deleting stored photos', async () => {
    const { addPlace, addStopPhotos, moveStopPhoto, removeStopPhoto, undo } = useEditor.getState();
    addPlace(seoul());
    const photoIds = () => film().stops[0].photoIds;

    await addStopPhotos(0, [photo('a'), photo('b'), photo('c')]);
    expect(savePhotos).toHaveBeenCalledTimes(1);
    expect(photoIds()).toEqual(['a', 'b', 'c']);
    expect(Object.keys(useEditor.getState().photos)).toEqual(['a', 'b', 'c']);

    moveStopPhoto(0, 2, 0);
    expect(photoIds()).toEqual(['c', 'a', 'b']);
    removeStopPhoto(0, 'a');
    expect(photoIds()).toEqual(['c', 'b']);
    expect(deletePhotos).not.toHaveBeenCalled();

    undo();
    expect(photoIds()).toEqual(['c', 'a', 'b']);
    expect(useEditor.getState().photos.a).toBeDefined();
    undo();
    expect(photoIds()).toEqual(['a', 'b', 'c']);
    undo();
    expect(photoIds()).toEqual([]);
  });

  it('follows the stop when it moves while its photos are being stored, and discards them when it is removed', async () => {
    const { addPlace, addStopPhotos, moveStop, removeStop } = useEditor.getState();
    const stored: (() => void)[] = [];
    vi.mocked(savePhotos).mockImplementation(() => new Promise<void>((resolve) => stored.push(resolve)));
    addPlace(seoul());
    addPlace(tokyo());

    const kept = addStopPhotos(0, [photo('kept')]);
    moveStop(0, 1);
    stored[0]();
    await kept;
    expect(film().stops.map((stop) => [stop.name, stop.photoIds])).toEqual([['도쿄', []], ['서울', ['kept']]]);

    const dropped = addStopPhotos(0, [photo('dropped')]);
    removeStop(0);
    stored[1]();
    await dropped;
    expect(deletePhotos).toHaveBeenCalledWith(['dropped']);
    expect(useEditor.getState().photos.dropped).toBeUndefined();
  });
});

describe('imports', () => {
  it('drops an import that finishes after its film was closed, along with the photos it stored', async () => {
    const other = newFilm('다른 영상');
    storedFilms.set(other.id, other);
    const imported = [{ name: '부산', lngLat: [129.07, 35.18] as LngLat, photoIds: ['p'] }];
    const session = editorSession();
    await useEditor.getState().openFilm(other.id);

    expect(await useEditor.getState().addImported(imported, undefined, [photo('p')], session)).toBe(false);
    expect(film().stops).toHaveLength(0);
    expect(savePhotos).not.toHaveBeenCalled();

    const stored: (() => void)[] = [];
    vi.mocked(savePhotos).mockImplementation(() => new Promise<void>((resolve) => stored.push(resolve)));
    const importing = useEditor.getState().addImported(imported, undefined, [photo('p')], editorSession());
    useEditor.getState().closeFilm();
    stored[0]();

    expect(await importing).toBe(false);
    expect(deletePhotos).toHaveBeenCalledWith(['p']);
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

  it('keeps the selection on the same stop through undo, not on whatever took its place', () => {
    const { addPlace, select, moveStop, undo } = useEditor.getState();
    addPlace(seoul());
    addPlace(tokyo());
    addPlace(paris());
    select({ kind: 'stop', index: 1 });
    moveStop(1, 2);
    expect(useEditor.getState().selection).toEqual({ kind: 'stop', index: 2 });

    undo();

    expect(useEditor.getState().selection).toEqual({ kind: 'stop', index: 1 });
    expect(film().stops[1].name).toBe('도쿄');

    undo();
    expect(useEditor.getState().selection).toEqual({ kind: 'stop', index: 1 });
    undo();
    expect(useEditor.getState().selection).toBeNull();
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

  it('keeps an edit unsaved when its write fails, says so, and retries until it is stored', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.mocked(saveFilm).mockRejectedValueOnce(new Error('quota'));
    useEditor.getState().rename('실패');

    expect(await saveNow()).toBe(false);
    expect(useEditor.getState().error).toBeTruthy();

    await vi.advanceTimersByTimeAsync(5000);
    expect(saveFilm).toHaveBeenCalledTimes(2);
    expect(await saveNow()).toBe(true);
    expect(storedFilms.get(film().id)).toMatchObject({ name: '실패' });
  });

  it('recovers an edit that never reached the database from its draft when the film is reopened', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const drafts = new Map<string, string>();
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string) => drafts.get(key) ?? null,
        setItem: (key: string, value: string) => void drafts.set(key, value),
        removeItem: (key: string) => void drafts.delete(key),
      },
    });
    vi.mocked(saveFilm).mockRejectedValue(new Error('quota'));
    vi.advanceTimersByTime(10);
    useEditor.getState().rename('초안');
    const filmId = film().id;
    expect(await saveNow()).toBe(false);
    useEditor.getState().closeFilm();

    await useEditor.getState().openFilm(filmId);

    expect(film().name).toBe('초안');
    vi.mocked(saveFilm).mockImplementation(storeFilm);
    expect(await saveNow()).toBe(true);
    expect(storedFilms.get(filmId)).toMatchObject({ name: '초안' });
    expect(drafts.size).toBe(0);
  });
});
