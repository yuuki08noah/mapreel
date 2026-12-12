import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { newFilm } from '../core/defaults';
import type { Film, Leg, LngLat, PhotoRecord, Stop, TravelMode } from '../core/types';
import { setLanguage } from '../i18n';
import type { Place } from '../services/geocode';
import { flightArcPath, greatCirclePath } from '../services/geometry';
import { directPath, routeLeg, type RoutedLeg } from '../services/routing';
import { deletePhotos, saveFilm, savePhotos } from '../storage/db';
import { editorSession, recoverDrafts, routeName, routeSearchLabel, saveNow, straightLegCount, useEditor, whenSaved } from './store';

const storedFilms = vi.hoisted(() => new Map<string, unknown>());

vi.mock('../services/routing', async (importOriginal) => ({ ...(await importOriginal<object>()), routeLeg: vi.fn() }));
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
  via: readonly LngLat[] | undefined;
  resolve: (result: RoutedLeg) => void;
}

const requests: RouteRequest[] = [];
let testIndex = 0;

/** Places shifted per test so the store's session route cache never answers for another test. */
function place(name: string, longitude: number, latitude: number, hub?: Place['hub']): Place {
  return { name, label: name, lngLat: [longitude + testIndex * 0.001, latitude], hub };
}

const seoul = () => place('서울', 126.98, 37.57);
const tokyo = () => place('도쿄', 139.76, 35.68);
const paris = () => place('파리', 2.35, 48.86);

const film = (): Film => useEditor.getState().film as Film;
const lastRequest = () => requests.at(-1) as RouteRequest;
const flushPromises = () => vi.advanceTimersByTimeAsync(0);
const photo = (id: string): PhotoRecord => ({ id, blob: new Blob(), thumb: new Blob(), width: 4, height: 3, name: `${id}.jpg` });

async function storeFilm(saved: Film): Promise<void> {
  storedFilms.set(saved.id, saved);
}

async function answer(request: RouteRequest, geometry: LngLat[], fallback = false, substitute?: RoutedLeg['substitute']): Promise<void> {
  request.resolve(substitute ? { geometry, fallback, substitute } : { geometry, fallback });
  await flushPromises();
}

/** Stands in for the browser's localStorage, which the store uses for drafts and for the film to resume.
 *  Like the real one it refuses a value that does not fit. */
function stubLocalStorage(maximumValueLength = Infinity): Map<string, string> {
  const entries = new Map<string, string>();
  vi.stubGlobal('window', {
    localStorage: {
      getItem: (key: string) => entries.get(key) ?? null,
      setItem: (key: string, value: string) => {
        if (value.length > maximumValueLength) throw new DOMException('quota', 'QuotaExceededError');
        entries.set(key, value);
      },
      removeItem: (key: string) => void entries.delete(key),
    },
  });
  return entries;
}

function stopAt(name: string, lngLat: LngLat): Stop {
  return { id: name, name, lngLat, photoIds: [], pause: null, zoom: null };
}

beforeEach(async () => {
  vi.useFakeTimers();
  testIndex++;
  requests.length = 0;
  vi.mocked(routeLeg).mockImplementation(
    (_from, _to, mode, signal, via) =>
      new Promise((resolve, reject) => {
        const abortSignal = signal as AbortSignal;
        requests.push({ mode, signal: abortSignal, via, resolve });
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
    const [routing] = requests;

    drawLeg(0, [[133, 38]]);

    expect(routing.signal.aborted).toBe(true);
    expect(film().legs[0]).toMatchObject({ drawn: true, mode: 'train', vehicle: 'train', status: 'ok', geometry: [from, [133, 38], to] });
    await answer(routing, [[1, 1], [2, 2]]);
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

    updateLeg(0, { mode: 'train' });
    updateLeg(0, { vehicle: 'balloon' });

    expect(film().legs[0]).toMatchObject({ drawn: true, mode: 'train', vehicle: 'balloon', geometry: drawn.geometry });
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
    expect(film().legs[0]).toMatchObject({ mode: 'train', status: 'ok', geometry: routed });
    expect(film().legs[0].drawn).toBeUndefined();
    expect(film().stops).toHaveLength(2);
    redo();
    expect(film().legs[0]).toMatchObject({ drawn: true, mode: 'train' });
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

describe('automatic travel mode', () => {
  const gimpoAirport = () => place('김포공항', 126.79, 37.56, 'airport');
  const jejuAirport = () => place('제주공항', 126.49, 33.51, 'airport');
  const jejuPort = () => place('제주항', 126.53, 33.52, 'port');
  const udoPort = () => place('우도항', 126.95, 33.5, 'port');
  const busanPort = () => place('부산항', 129.04, 35.1, 'port');
  const busan = () => place('부산', 129.08, 35.18);
  const jeju = () => place('제주', 126.53, 33.5);
  const seogwipo = () => place('서귀포', 126.56, 33.25);
  const bangkok = () => place('방콕', 100.5, 13.75);

  it('flies between airports and sails between ports; otherwise takes the train, or flies past 1200 km', () => {
    const { addPlace } = useEditor.getState();
    for (const added of [gimpoAirport(), jejuAirport(), jejuPort(), busanPort(), busan(), bangkok()]) addPlace(added);

    expect(film().stops.map((stop) => stop.hub)).toEqual(['airport', 'airport', 'port', 'port', undefined, undefined]);
    expect(film().legs.map((leg) => [leg.mode, leg.vehicle, leg.modeAuto])).toEqual([
      ['flight', 'plane', true],
      ['train', 'train', true],
      ['sea', 'boat', true],
      ['train', 'train', true],
      ['flight', 'plane', true],
    ]);
  });

  it('picks the mode for the new pair a reorder makes and leaves the mode the user chose', () => {
    const { addPlace, updateLeg, moveStop } = useEditor.getState();
    addPlace(seoul());
    addPlace(busan());
    addPlace(bangkok());
    updateLeg(0, { mode: 'bus' });
    expect(film().legs[0]).toMatchObject({ mode: 'bus', vehicle: 'bus' });
    expect(film().legs[0].modeAuto).toBeUndefined();

    moveStop(2, 0);

    expect(film().legs.map((leg) => [leg.mode, leg.modeAuto])).toEqual([
      ['flight', true],
      ['bus', undefined],
    ]);
  });

  it('takes a train with no railway by road on the route it got, with no second request and no undo step', async () => {
    const { addPlace, undo, redo } = useEditor.getState();
    addPlace(seoul());
    addPlace(busan());
    const road: LngLat[] = [[126.98, 37.57], [128, 36.5], [129.08, 35.18]];

    await answer(requests[0], road, false, 'road');

    expect(film().legs[0]).toMatchObject({ mode: 'drive', vehicle: 'car', modeAuto: true, status: 'ok', geometry: road });
    expect(requests).toHaveLength(1);
    undo();
    expect(film().legs).toHaveLength(0);
    redo();
    expect(film().legs[0]).toMatchObject({ mode: 'drive', geometry: road });
  });

  it('flies a train or boat left with only a straight line, unless the hop is under 80 km', async () => {
    const { addPlace } = useEditor.getState();
    for (const added of [seoul(), jeju(), seogwipo(), busanPort(), jejuPort(), udoPort()]) addPlace(added);
    const lngLats = film().stops.map((stop) => stop.lngLat);
    const straight = (index: number): LngLat[] => [lngLats[index], lngLats[index + 1]];
    const routed: LngLat[] = [lngLats[2], [127.5, 34.5], lngLats[3]];

    // Three requests run at a time, in leg order: each answer lets the next leg's request start.
    await answer(requests[0], straight(0), true, 'direct');
    await answer(requests[1], straight(1), true, 'direct');
    await answer(requests[2], routed);
    await answer(requests[3], straight(3), true, 'direct');
    await answer(requests[4], straight(4), true, 'direct');

    const [seoulToJeju, jejuToSeogwipo, , busanToJejuPort, jejuToUdo] = film().legs;
    expect(seoulToJeju).toMatchObject({ mode: 'flight', vehicle: 'plane', modeAuto: true, geometry: directPath(lngLats[0], lngLats[1], 'flight') });
    expect(seoulToJeju.fallback).toBeUndefined();
    expect(jejuToSeogwipo).toMatchObject({ mode: 'line', vehicle: 'none', geometry: straight(1) });
    expect(busanToJejuPort).toMatchObject({ mode: 'flight', geometry: directPath(lngLats[3], lngLats[4], 'flight') });
    expect(jejuToUdo).toMatchObject({ mode: 'sea', fallback: true });
    expect(straightLegCount(film())).toBe(1);
  });

  it('keeps a mode the user chose even when it finds no way of its own', async () => {
    const { addPlace, updateLeg } = useEditor.getState();
    addPlace(seoul());
    addPlace(jeju());
    updateLeg(0, { mode: 'drive' });
    updateLeg(0, { mode: 'train' });

    await answer(lastRequest(), film().stops.map((stop) => stop.lngLat), true, 'direct');

    expect(film().legs[0]).toMatchObject({ mode: 'train', fallback: true });
    expect(film().legs[0].modeAuto).toBeUndefined();
  });

  it('picks the mode again when a stop of an automatic leg moves', () => {
    const { addPlace, updateStop } = useEditor.getState();
    addPlace(seoul());
    addPlace(busan());

    updateStop(1, { lngLat: bangkok().lngLat });

    expect(film().legs[0]).toMatchObject({ mode: 'flight', vehicle: 'plane', modeAuto: true, status: 'pending' });
    expect(lastRequest().mode).toBe('flight');
  });
});

describe('via points', () => {
  it('routes the leg through its via points again after each add, move and remove, one undo step each', async () => {
    const { addPlace, addVia, moveVia, removeVia, undo, redo } = useEditor.getState();
    addPlace(seoul());
    addPlace(tokyo());
    await answer(requests[0], [[126.98, 37.57], [139.76, 35.68]]);

    addVia(0, 0, [133, 38]);
    expect(film().legs[0]).toMatchObject({ via: [[133, 38]], status: 'pending', geometry: [] });
    expect(lastRequest().via).toEqual([[133, 38]]);
    const throughVia: LngLat[] = [[126.98, 37.57], [133, 38], [139.76, 35.68]];
    await answer(lastRequest(), throughVia);
    expect(film().legs[0]).toMatchObject({ status: 'ok', geometry: throughVia });

    moveVia(0, 0, [134, 39]);
    const moving = lastRequest();
    expect(moving.via).toEqual([[134, 39]]);
    addVia(0, 1, [136, 37]);
    expect(moving.signal.aborted).toBe(true);
    expect(lastRequest().via).toEqual([[134, 39], [136, 37]]);
    removeVia(0, 0);
    expect(film().legs[0].via).toEqual([[136, 37]]);
    expect(lastRequest().via).toEqual([[136, 37]]);

    undo();
    expect(film().legs[0].via).toEqual([[134, 39], [136, 37]]);
    undo();
    expect(film().legs[0].via).toEqual([[134, 39]]);
    undo();
    expect(film().legs[0]).toMatchObject({ via: [[133, 38]], status: 'ok', geometry: throughVia });
    undo();
    expect(film().legs[0].via).toBeUndefined();
    redo();
    expect(film().legs[0].via).toEqual([[133, 38]]);
  });

  it('keeps the via points when the mode changes or a stop moves, and after the film is reopened', async () => {
    const { addPlace, addVia, updateLeg, updateStop } = useEditor.getState();
    addPlace(seoul());
    addPlace(tokyo());
    addVia(0, 0, [133, 38]);

    updateLeg(0, { mode: 'sea' });
    expect(film().legs[0]).toMatchObject({ mode: 'sea', via: [[133, 38]], status: 'pending' });
    expect(lastRequest()).toMatchObject({ mode: 'sea', via: [[133, 38]] });

    updateStop(1, { lngLat: [140.5, 36] });
    expect(film().legs[0]).toMatchObject({ via: [[133, 38]], status: 'pending' });
    expect(lastRequest()).toMatchObject({ mode: 'sea', via: [[133, 38]] });
    await answer(lastRequest(), [[126.98, 37.57], [133, 38], [140.5, 36]]);

    const filmId = film().id;
    useEditor.getState().closeFilm();
    await useEditor.getState().openFilm(filmId);
    expect(film().legs[0]).toMatchObject({ mode: 'sea', via: [[133, 38]], status: 'ok' });
  });

  it('turns a hand-drawn leg back into a route when its route is edited, which undo takes back', () => {
    const { addPlace, drawLeg, startRouteEditing, addVia, undo } = useEditor.getState();
    addPlace(seoul());
    addPlace(tokyo());
    drawLeg(0, [[133, 38]]);
    const drawn = film().legs[0];
    const requestCount = requests.length;

    startRouteEditing(0);
    expect(useEditor.getState().routeEditLegId).toBe(drawn.id);
    expect(film().legs[0]).toMatchObject({ status: 'pending', geometry: [] });
    expect(film().legs[0].drawn).toBeUndefined();
    expect(requests).toHaveLength(requestCount + 1);
    expect(lastRequest().via).toBeUndefined();

    undo();
    expect(film().legs[0]).toEqual(drawn);
    expect(useEditor.getState().routeEditLegId).toBe(drawn.id);

    addVia(0, 0, [135, 36]);
    expect(film().legs[0]).toMatchObject({ via: [[135, 36]], status: 'pending' });
    expect(film().legs[0].drawn).toBeUndefined();
    expect(lastRequest().via).toEqual([[135, 36]]);
  });

  it('resets the route to the automatic one as one undo step, served from the routes already found', async () => {
    const { addPlace, addVia, resetRoute, undo } = useEditor.getState();
    addPlace(seoul());
    addPlace(tokyo());
    const automatic: LngLat[] = [[126.98, 37.57], [139.76, 35.68]];
    await answer(requests[0], automatic);
    addVia(0, 0, [133, 38]);
    const requestCount = requests.length;

    resetRoute(0);

    expect(film().legs[0]).toMatchObject({ status: 'ok', geometry: automatic });
    expect(film().legs[0].via).toBeUndefined();
    expect(requests).toHaveLength(requestCount);
    undo();
    expect(film().legs[0].via).toEqual([[133, 38]]);
  });

  it('leaves route editing when its leg goes away or the film plays', async () => {
    const { addPlace, startRouteEditing, removeStop, setPlaying, undo } = useEditor.getState();
    addPlace(seoul());
    addPlace(tokyo());
    addPlace(paris());
    startRouteEditing(1);
    expect(useEditor.getState()).toMatchObject({ routeEditLegId: film().legs[1].id, selection: { kind: 'leg', index: 1 } });

    removeStop(2);
    expect(useEditor.getState().routeEditLegId).toBeNull();
    undo();

    startRouteEditing(0);
    await answer(requests[0], [[126.98, 37.57], [139.76, 35.68]]);
    await answer(lastRequest(), [[139.76, 35.68], [2.35, 48.86]]);
    setPlaying(true);
    expect(useEditor.getState()).toMatchObject({ playing: true, routeEditLegId: null });
  });
});

describe('route fallback', () => {
  it('routes a straight leg again when the film is reopened, and once more 65 s later unless the film is playing', async () => {
    const { addPlace } = useEditor.getState();
    addPlace(seoul());
    addPlace(tokyo());
    const line: LngLat[] = [[126.98, 37.57], [139.76, 35.68]];
    await answer(requests[0], line, true);
    expect(straightLegCount(film())).toBe(1);
    const filmId = film().id;

    useEditor.getState().closeFilm();
    await useEditor.getState().openFilm(filmId);

    expect(film().legs[0]).toMatchObject({ status: 'pending', geometry: [] });
    expect(requests).toHaveLength(2);
    await answer(requests[1], line, true);
    const [leg] = film().legs;
    expect(leg).toMatchObject({ status: 'ok', fallback: true });
    expect(useEditor.getState().legNotices[leg.id]).toBeTruthy();
    expect(useEditor.getState().canUndo).toBe(false);

    useEditor.getState().setPlaying(true);
    await vi.advanceTimersByTimeAsync(65_000);
    expect(requests).toHaveLength(2);
    useEditor.getState().setPlaying(false);
    await vi.advanceTimersByTimeAsync(65_000);

    expect(requests).toHaveLength(3);
    await answer(requests[2], [[126.98, 37.57], [133, 40], [139.76, 35.68]]);
    expect(film().legs[0].fallback).toBeUndefined();
    expect(useEditor.getState().legNotices).toEqual({});
    expect(straightLegCount(film())).toBe(0);
  });

  it('sends every straight leg back to routing at once, leaving drawn legs and the undo history alone', async () => {
    const { addPlace, drawLeg, rerouteStraightLegs } = useEditor.getState();
    addPlace(seoul());
    addPlace(tokyo());
    addPlace(paris());
    addPlace(place('런던', -0.12, 51.5));
    await answer(requests[0], [[126.98, 37.57], [139.76, 35.68]], true);
    await answer(requests[1], [[139.76, 35.68], [2.35, 48.86]], true);
    drawLeg(2, [[1, 50]]);
    expect(straightLegCount(film())).toBe(2);
    expect(requests).toHaveLength(3);
    const undoSteps = useEditor.getState().canUndo;

    rerouteStraightLegs();

    expect(film().legs.map((leg) => leg.status)).toEqual(['pending', 'pending', 'ok']);
    expect(film().legs[2].drawn).toBe(true);
    expect(requests).toHaveLength(5);
    expect(useEditor.getState().canUndo).toBe(undoSteps);
  });
});

describe('playback while routes load', () => {
  it('counts the legs still waiting for a route, which keeps playback and export waiting', async () => {
    const { addPlace } = useEditor.getState();
    expect(routeSearchLabel(film())).toBeNull();
    addPlace(seoul());
    addPlace(tokyo());
    addPlace(paris());
    expect(routeSearchLabel(film())).toBe('Finding routes 0/2');

    await answer(requests[1], [[139.76, 35.68], [2.35, 48.86]]);
    expect(routeSearchLabel(film())).toBe('Finding routes 1/2');
    expect(routeSearchLabel(film(), 'ko')).toBe('길 찾는 중 1/2');
    await answer(requests[0], [[126.98, 37.57], [139.76, 35.68]], true);

    expect(routeSearchLabel(film())).toBeNull();
  });

  it('waits for the routes when play is asked for, then starts by itself', async () => {
    const { addPlace, setPlaying } = useEditor.getState();
    addPlace(seoul());
    addPlace(tokyo());

    setPlaying(true);

    expect(useEditor.getState()).toMatchObject({ playing: false, waitingToPlay: true, previewing: false });
    await answer(requests[0], [[126.98, 37.57], [133, 40], [139.76, 35.68]]);
    expect(useEditor.getState()).toMatchObject({ playing: true, waitingToPlay: false, previewing: true });
  });

  it('cancels the wait when play is asked for again', async () => {
    const { addPlace, setPlaying } = useEditor.getState();
    addPlace(seoul());
    addPlace(tokyo());

    setPlaying(true);
    setPlaying(true);

    expect(useEditor.getState().waitingToPlay).toBe(false);
    await answer(requests[0], [[126.98, 37.57], [139.76, 35.68]]);
    expect(useEditor.getState()).toMatchObject({ playing: false, previewing: false });
  });

  it('stops to wait when a leg needs its route again mid-playback, and goes on once it arrives', async () => {
    const { addPlace, setPlaying, updateLeg } = useEditor.getState();
    addPlace(seoul());
    addPlace(tokyo());
    await answer(requests[0], [[126.98, 37.57], [139.76, 35.68]]);
    setPlaying(true);
    expect(useEditor.getState().playing).toBe(true);

    updateLeg(0, { mode: 'sea' });

    expect(useEditor.getState()).toMatchObject({ playing: false, waitingToPlay: true, previewing: true });
    await answer(requests[1], [[126.98, 37.57], [133, 36], [139.76, 35.68]]);
    expect(useEditor.getState()).toMatchObject({ playing: true, waitingToPlay: false });
  });
});

describe('routes from older builds', () => {
  const VEHICLES = { flight: 'plane', sea: 'boat', train: 'train' } as const;

  function routedLeg(id: string, from: Stop, to: Stop, mode: keyof typeof VEHICLES, geometry: LngLat[], extra?: Partial<Leg>): Leg {
    return { id, from: from.id, to: to.id, mode, vehicle: VEHICLES[mode], geometry, status: 'ok', duration: null, zoom: null, camera: 'auto', ...extra };
  }
  const flightLeg = (id: string, from: Stop, to: Stop, geometry: LngLat[], extra?: Partial<Leg>): Leg => routedLeg(id, from, to, 'flight', geometry, extra);

  it('gives a flight still on the old great circle the current arc when the film opens: saved, not an undo step', async () => {
    const stops = [stopAt('서울', [126.98, 37.57]), stopAt('도쿄', [139.76, 35.68]), stopAt('파리', [2.35, 48.86]), stopAt('런던', [-0.12, 51.5])];
    const lngLats = stops.map((stop) => stop.lngLat);
    const track: LngLat[] = [lngLats[1], [100, 10], lngLats[2]];
    const drawn: LngLat[] = [lngLats[2], [1, 52], lngLats[3]];
    const stored: Film = {
      ...newFilm('비행'),
      stops,
      legs: [
        flightLeg('old', stops[0], stops[1], greatCirclePath(lngLats[0], lngLats[1], 100_000)),
        flightLeg('track', stops[1], stops[2], track),
        flightLeg('drawn', stops[2], stops[3], drawn, { drawn: true }),
      ],
    };
    storedFilms.set(stored.id, stored);

    await useEditor.getState().openFilm(stored.id);

    expect(film().legs.map((leg) => leg.geometry)).toEqual([directPath(lngLats[0], lngLats[1], 'flight'), track, drawn]);
    expect(useEditor.getState().canUndo).toBe(false);
    expect(requests).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(500);
    expect(storedFilms.get(stored.id)).toMatchObject({ legs: [{ geometry: directPath(lngLats[0], lngLats[1], 'flight') }, { geometry: track }, { geometry: drawn }] });

    vi.mocked(saveFilm).mockClear();
    await useEditor.getState().openFilm(stored.id);
    await vi.advanceTimersByTimeAsync(500);
    expect(saveFilm).not.toHaveBeenCalled();
  });

  it('redraws a flight older builds drew on an arc through closed airspace', async () => {
    const stops = [stopAt('서울', [126.98, 37.57]), stopAt('베이징', [116.4, 39.9])];
    const [seoul, beijing] = stops.map((stop) => stop.lngLat);
    const stored: Film = { ...newFilm('비행'), stops, legs: [flightLeg('arc', stops[0], stops[1], flightArcPath(seoul, beijing))] };
    storedFilms.set(stored.id, stored);

    await useEditor.getState().openFilm(stored.id);

    expect(film().legs[0]).toMatchObject({ geometry: directPath(seoul, beijing, 'flight'), routeVersion: 2 });
    expect(film().legs[0].geometry).not.toEqual(flightArcPath(seoul, beijing));
    expect(useEditor.getState().canUndo).toBe(false);
    expect(requests).toHaveLength(0);
  });

  it('routes again a boat still on the great circle and a train routed by road when the film opens: saved, not an undo step', async () => {
    const stops = [stopAt('부산', [129.0081, 35.097]), stopAt('제주', [126.5219, 33.5101]), stopAt('목포', [126.3958, 34.8068]), stopAt('서울', [126.98, 37.57]), stopAt('대전', [127.38, 36.35])];
    const lngLats = stops.map((stop) => stop.lngLat);
    const lanes: LngLat[] = [lngLats[1], [126.2, 34.0], lngLats[2]];
    const railway: LngLat[] = [lngLats[3], [127.1, 36.9], lngLats[4]];
    const stored: Film = {
      ...newFilm('배와 기차'),
      stops,
      legs: [
        routedLeg('great circle', stops[0], stops[1], 'sea', greatCirclePath(lngLats[0], lngLats[1])),
        routedLeg('lanes', stops[1], stops[2], 'sea', lanes, { routeVersion: 2 }),
        routedLeg('road', stops[2], stops[3], 'train', [lngLats[2], [126.9, 35.9], lngLats[3]]),
        routedLeg('railway', stops[3], stops[4], 'train', railway, { routeVersion: 2 }),
      ],
    };
    storedFilms.set(stored.id, stored);

    await useEditor.getState().openFilm(stored.id);

    expect(requests.map((request) => request.mode)).toEqual(['sea', 'train']);
    expect(film().legs.map((leg) => leg.status)).toEqual(['pending', 'ok', 'pending', 'ok']);
    const sailed: LngLat[] = [lngLats[0], [128.3, 34.2], lngLats[1]];
    const railed: LngLat[] = [lngLats[2], [126.8, 36.0], lngLats[3]];
    await answer(requests[0], sailed);
    await answer(requests[1], railed);
    expect(film().legs.map((leg) => leg.geometry)).toEqual([sailed, lanes, railed, railway]);
    expect(useEditor.getState().canUndo).toBe(false);
    await vi.advanceTimersByTimeAsync(500);
    expect(storedFilms.get(stored.id)).toMatchObject({
      legs: [{ geometry: sailed, routeVersion: 2 }, { geometry: lanes }, { geometry: railed, routeVersion: 2 }, { geometry: railway }],
    });

    requests.length = 0;
    vi.mocked(saveFilm).mockClear();
    await useEditor.getState().openFilm(stored.id);
    await vi.advanceTimersByTimeAsync(500);
    expect(requests).toHaveLength(0);
    expect(saveFilm).not.toHaveBeenCalled();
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
    const drafts = stubLocalStorage();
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
    expect(drafts.has(`mapreel:draft:${filmId}`)).toBe(false);
  });

  it('lists a film as its draft when the page closed before the edit reached the database, and stores it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    stubLocalStorage();
    vi.mocked(saveFilm).mockRejectedValue(new Error('quota'));
    vi.advanceTimersByTime(10);
    useEditor.getState().rename('초안');
    const filmId = film().id;
    expect(await saveNow()).toBe(false);
    useEditor.getState().closeFilm();
    const stored = storedFilms.get(filmId) as Film;
    expect(stored.name).toBe('테스트');
    vi.mocked(saveFilm).mockImplementation(storeFilm);

    const untouched = [newFilm('다른 영상')];
    expect(recoverDrafts(untouched)).toBe(untouched);
    const [listed] = recoverDrafts([stored]);

    expect(listed.name).toBe('초안');
    await flushPromises();
    expect(storedFilms.get(filmId)).toMatchObject({ name: '초안' });
  });

  it('keeps a draft without the routes when the whole film does not fit, and routes again when it is reopened', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { addPlace, updateStop } = useEditor.getState();
    addPlace(seoul());
    addPlace(tokyo());
    const [from, to] = film().stops.map((stop) => stop.lngLat);
    const longRoute: LngLat[] = Array.from({ length: 2000 }, (_, index) => [from[0] + ((to[0] - from[0]) * index) / 1999, from[1] + ((to[1] - from[1]) * index) / 1999]);
    await answer(requests[0], longRoute);
    await vi.advanceTimersByTimeAsync(500);
    const filmId = film().id;
    const drafts = stubLocalStorage(5000);
    vi.mocked(saveFilm).mockRejectedValue(new Error('quota'));

    updateStop(0, { caption: '출발' });
    expect(await saveNow()).toBe(false);
    useEditor.getState().closeFilm();
    expect(drafts.has(`mapreel:draft:${filmId}`)).toBe(true);
    await useEditor.getState().openFilm(filmId);

    expect(film().stops[0].caption).toBe('출발');
    expect(film().legs[0]).toMatchObject({ status: 'pending', geometry: [] });
    expect(requests).toHaveLength(2);
  });
});

describe('save state', () => {
  const saveState = () => {
    const { saveStatus, lastSavedAt } = useEditor.getState();
    return { saveStatus, lastSavedAt };
  };

  it('shows saving from the edit until the write lands, then saved with the time', async () => {
    expect(saveState()).toEqual({ saveStatus: 'saved', lastSavedAt: null });

    useEditor.getState().rename('가을');
    expect(saveState().saveStatus).toBe('saving');
    await vi.advanceTimersByTimeAsync(499);
    expect(saveState().saveStatus).toBe('saving');

    await vi.advanceTimersByTimeAsync(1);
    expect(saveState()).toEqual({ saveStatus: 'saved', lastSavedAt: Date.now() });
  });

  it('stays saving while a newer edit waits behind the write in flight', async () => {
    const writes: (() => void)[] = [];
    vi.mocked(saveFilm).mockImplementation((saved) => new Promise<void>((resolve) => writes.push(() => resolve(storeFilm(saved)))));
    useEditor.getState().rename('첫째');
    await vi.advanceTimersByTimeAsync(500);
    useEditor.getState().rename('둘째');

    writes[0]();
    await flushPromises();
    expect(saveState().saveStatus).toBe('saving');

    await vi.advanceTimersByTimeAsync(500);
    writes[1]();
    await flushPromises();
    expect(saveState().saveStatus).toBe('saved');
    expect(storedFilms.get(film().id)).toMatchObject({ name: '둘째' });
  });

  it('turns to error when the write fails and back to saved once a retry gets through', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.mocked(saveFilm).mockRejectedValueOnce(new Error('quota'));
    useEditor.getState().rename('실패');

    expect(await saveNow()).toBe(false);
    expect(saveState()).toEqual({ saveStatus: 'error', lastSavedAt: null });

    const retry = saveNow();
    expect(saveState().saveStatus).toBe('saving');
    expect(await retry).toBe(true);
    expect(saveState().saveStatus).toBe('saved');
    expect(storedFilms.get(film().id)).toMatchObject({ name: '실패' });
  });

  it('says nothing about a write that lands after another film was opened', async () => {
    const writes: (() => void)[] = [];
    vi.mocked(saveFilm).mockImplementation((saved) => new Promise<void>((resolve) => writes.push(() => resolve(storeFilm(saved)))));
    const other = newFilm('다른 영상');
    storedFilms.set(other.id, other);
    useEditor.getState().rename('닫기 전');

    const opening = useEditor.getState().openFilm(other.id);
    writes[0]();
    await opening;

    expect(film().id).toBe(other.id);
    expect(saveState()).toEqual({ saveStatus: 'saved', lastSavedAt: null });
  });
});

describe('automatic name', () => {
  async function openUnnamedFilm(): Promise<void> {
    const created = newFilm();
    storedFilms.set(created.id, created);
    await useEditor.getState().openFilm(created.id);
  }

  it('follows the route as stops come, go and are renamed', async () => {
    await openUnnamedFilm();
    const { addPlace, removeStop, updateStop } = useEditor.getState();
    expect(film().name).toBe('New trip');

    addPlace(seoul());
    expect(film().name).toBe('서울');
    addPlace(tokyo());
    expect(film().name).toBe('서울 → 도쿄');
    addPlace(paris());
    addPlace(place('런던', -0.12, 51.5));
    addPlace(place('뉴욕', -74, 40.7));
    expect(film().name).toBe('서울 → 뉴욕 + 3 more');

    removeStop(4);
    expect(film().name).toBe('서울 → 런던 + 2 more');
    updateStop(0, { name: '인천' });
    expect(film().name).toBe('인천 → 런던 + 2 more');
  });

  it('names a round trip after where it went, not where it started', () => {
    const names = (...stops: string[]) => routeName(stops.map((name) => ({ name })));
    expect(names('Seoul', 'Busan', 'Seoul')).toBe('Seoul → Busan');
    expect(names('Seoul', 'Busan', 'Jeju', 'Seoul')).toBe('Seoul → Jeju + 1 more');
    expect(names('Seoul', 'Seoul')).toBe('Seoul → Seoul');
    expect(routeName([{ name: '서울' }, { name: '부산' }, { name: '제주' }, { name: '서울' }], 'ko')).toBe('서울 → 제주 외 1곳');
  });

  it('names the route in the interface language of the moment, and leaves the name alone on a switch until the stops change', async () => {
    setLanguage('ko');
    try {
      await openUnnamedFilm();
      const { addPlace } = useEditor.getState();
      expect(film().name).toBe('새 여행');
      addPlace(seoul());
      addPlace(tokyo());
      addPlace(paris());
      expect(film().name).toBe('서울 → 파리 외 1곳');

      setLanguage('en');
      const filmId = film().id;
      useEditor.getState().closeFilm();
      await whenSaved();
      await useEditor.getState().openFilm(filmId);
      expect(film().name).toBe('서울 → 파리 외 1곳');
      addPlace(place('런던', -0.12, 51.5));
      expect(film().name).toBe('서울 → 런던 + 2 more');
    } finally {
      setLanguage('en');
    }
  });

  it('stops following the route once the user renames the film, until that rename is undone', async () => {
    await openUnnamedFilm();
    const { addPlace, rename, undo } = useEditor.getState();
    addPlace(seoul());
    addPlace(tokyo());
    vi.advanceTimersByTime(1000);

    rename('겨울 여행');
    vi.advanceTimersByTime(1000);
    addPlace(paris());
    expect(film()).toMatchObject({ name: '겨울 여행', autoName: false });

    undo();
    undo();
    expect(film()).toMatchObject({ name: '서울 → 도쿄', autoName: true });
    addPlace(paris());
    expect(film().name).toBe('서울 → 파리 + 1 more');
  });

  it('renames a film that kept the old default name when it is opened, and leaves a film the user named alone', async () => {
    const stops = [stopAt('서울', [126.98, 37.57]), stopAt('부산', [129.07, 35.18])];
    const untouched: Film = { ...newFilm('새 영상'), stops };
    delete untouched.autoName;
    const untitled: Film = { ...newFilm('새 여행'), stops };
    delete untitled.autoName;
    const named: Film = { ...newFilm('제주 여행'), stops };
    delete named.autoName;
    storedFilms.set(untouched.id, untouched);
    storedFilms.set(untitled.id, untitled);
    storedFilms.set(named.id, named);

    await useEditor.getState().openFilm(untouched.id);
    expect(film()).toMatchObject({ name: '서울 → 부산', autoName: true });
    await vi.advanceTimersByTimeAsync(500);
    expect(storedFilms.get(untouched.id)).toMatchObject({ name: '서울 → 부산', autoName: true });

    await useEditor.getState().openFilm(untitled.id);
    expect(film()).toMatchObject({ name: '서울 → 부산', autoName: true });

    await useEditor.getState().openFilm(named.id);
    expect(film().name).toBe('제주 여행');
    useEditor.getState().addPlace(tokyo());
    expect(film().name).toBe('제주 여행');
  });

  it('keeps the film to resume, under its current name, where the landing page reads it', async () => {
    const storage = stubLocalStorage();
    await openUnnamedFilm();
    const lastFilm = () => JSON.parse(storage.get('mapreel:lastFilm') as string) as unknown;
    expect(lastFilm()).toEqual({ id: film().id, name: 'New trip' });

    useEditor.getState().addPlace(seoul());
    useEditor.getState().addPlace(tokyo());
    useEditor.getState().closeFilm();
    await whenSaved();

    expect(lastFilm()).toMatchObject({ name: '서울 → 도쿄' });
  });
});

describe('leaving mid-routing', () => {
  it('stores a leg that still waits for its route and requests the route again when the film is reopened', async () => {
    const { addPlace } = useEditor.getState();
    addPlace(seoul());
    addPlace(tokyo());
    const filmId = film().id;

    useEditor.getState().closeFilm();
    await whenSaved();

    expect(requests[0].signal.aborted).toBe(true);
    expect(storedFilms.get(filmId)).toMatchObject({ stops: [{ name: '서울' }, { name: '도쿄' }], legs: [{ status: 'pending', geometry: [] }] });

    await useEditor.getState().openFilm(filmId);
    expect(requests).toHaveLength(2);
    const routed: LngLat[] = [[126.98, 37.57], [133, 40], [139.76, 35.68]];
    await answer(requests[1], routed);
    await vi.advanceTimersByTimeAsync(500);

    expect(film().legs[0]).toMatchObject({ status: 'ok', geometry: routed });
    expect(storedFilms.get(filmId)).toMatchObject({ legs: [{ status: 'ok', geometry: routed }] });
  });
});
