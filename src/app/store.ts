// OWNER: editor-core agent (implements). Other UI code only imports `useEditor` and the types below.
import { create } from 'zustand';
import { DEFAULT_SETTINGS, DEFAULT_VEHICLE, guessMode, newFilm, uid } from '../core/defaults';
import type { Film, FilmSettings, Leg, LegStatus, LngLat, PhotoRecord, Stop, TravelMode } from '../core/types';
import type { Place } from '../services/geocode';
import type { ImportedStop } from '../services/importers';
import { routeLeg } from '../services/routing';
import { getFilm, getPhoto, saveFilm, savePhotos } from '../storage/db';
import { distanceKm } from './geo';

export type Tab = 'route' | 'style' | 'timing' | 'titles' | 'export';
export type Selection = { kind: 'stop'; index: number } | { kind: 'leg'; index: number } | null;
export type LegPatch = Partial<Pick<Leg, 'mode' | 'vehicle' | 'duration' | 'zoom' | 'camera'>>;
export type StopPatch = Partial<Pick<Stop, 'name' | 'lngLat' | 'pause' | 'zoom' | 'caption' | 'photoIds'>>;

export interface EditorState {
  film: Film | null;
  /** Photo metadata for the open film, by id. */
  photos: Record<string, PhotoRecord>;
  selection: Selection;
  tab: Tab;
  /** Preview playback. `time` is the playhead in seconds. */
  playing: boolean;
  time: number;
  /** True while the stage shows a timeline frame (playing or paused on a seek) instead of the editable overview. */
  previewing: boolean;
  canUndo: boolean;
  canRedo: boolean;
  /** Last user-facing error (routing/import), cleared by `dismissError`. */
  error: string | null;
  /** Why a leg's route is approximate or missing, by leg id. Session-only, never persisted with the film. */
  legNotices: Record<string, string>;

  openFilm(id: string): Promise<void>;
  createFilm(name?: string): Promise<string>;
  closeFilm(): void;
  rename(name: string): void;

  /** Inserts a stop (end by default) and (re)routes the affected legs. */
  addPlace(place: Place, at?: number): void;
  /** Appends imported stops; optional pre-routed geometries for the new legs between them. */
  addImported(stops: ImportedStop[], legGeometries?: (Stop['lngLat'][] | undefined)[], photos?: PhotoRecord[]): Promise<void>;
  removeStop(index: number): void;
  moveStop(from: number, to: number): void;
  updateStop(index: number, patch: StopPatch): void;
  /** Changing `mode` re-routes the leg and resets vehicle to the mode default unless `vehicle` is also given. */
  updateLeg(index: number, patch: LegPatch): void;
  /** Requests the route again after a fallback or failure. Not an undo step. */
  rerouteLeg(index: number): void;
  setSettings(patch: Partial<FilmSettings>): void;

  select(sel: Selection): void;
  setTab(tab: Tab): void;
  /** Starting playback enters preview. */
  setPlaying(playing: boolean): void;
  /** Moves the playhead and enters preview (paused unless already playing). */
  seek(time: number): void;
  /** Leaves preview and returns to the editable overview. */
  stopPreview(): void;
  undo(): void;
  redo(): void;
  dismissError(): void;
}

const HISTORY_LIMIT = 100;
const COALESCE_WINDOW_MS = 400;
const AUTOSAVE_DELAY_MS = 500;
const MAX_CONCURRENT_ROUTES = 3;
const ROUTE_CACHE_LIMIT = 256;

const FALLBACK_NOTICE = '길을 찾지 못해 직선으로 이었어요';
const ROUTE_FAILED_NOTICE = '경로를 불러오지 못했어요';

const NO_PHOTOS: Record<string, PhotoRecord> = {};
const NO_NOTICES: Record<string, string> = {};

const CLOSED_SESSION = {
  film: null,
  photos: NO_PHOTOS,
  selection: null,
  tab: 'route',
  playing: false,
  time: 0,
  previewing: false,
  canUndo: false,
  canRedo: false,
  error: null,
  legNotices: NO_NOTICES,
} satisfies Partial<EditorState>;

const history = { past: [] as Film[], future: [] as Film[], lastKind: null as string | null, lastAt: 0 };

function resetHistory(): void {
  history.past = [];
  history.future = [];
  history.lastKind = null;
}

/** Applies a user edit. Edits of the same non-null `kind` within the coalescing window share one undo step. */
function commit(patch: Partial<Film>, kind: string | null, extra?: Partial<EditorState>): void {
  const state = useEditor.getState();
  const previous = state.film;
  if (!previous) return;
  const now = Date.now();
  if (kind === null || kind !== history.lastKind || now - history.lastAt >= COALESCE_WINDOW_MS) {
    history.past.push(previous);
    if (history.past.length > HISTORY_LIMIT) history.past.shift();
  }
  if (history.future.length > 0) history.future = [];
  history.lastKind = kind;
  history.lastAt = now;

  const film: Film = { ...previous, ...patch, updatedAt: now };
  const next: Partial<EditorState> = extra ?? {};
  next.film = film;
  next.canUndo = true;
  next.canRedo = false;
  if (patch.legs) next.legNotices = noticesFor(film, state.legNotices);
  useEditor.setState(next);
  if (patch.legs) syncRouting();
  scheduleSave();
}

function restore(film: Film): void {
  const state = useEditor.getState();
  history.lastKind = null;
  useEditor.setState({
    film,
    canUndo: history.past.length > 0,
    canRedo: history.future.length > 0,
    selection: clampSelection(state.selection, film),
    legNotices: noticesFor(film, state.legNotices),
  });
  syncRouting();
  scheduleSave();
}

function clampSelection(selection: Selection, film: Film): Selection {
  if (!selection) return null;
  const count = selection.kind === 'stop' ? film.stops.length : film.legs.length;
  return selection.index < count ? selection : null;
}

function differs<T extends object>(target: T, patch: Partial<T>): boolean {
  for (const key in patch) if (!Object.is(patch[key], target[key])) return true;
  return false;
}

let saveTimer: ReturnType<typeof setTimeout> | undefined;
let unsaved = false;
let pendingSave: Promise<void> = Promise.resolve();

function scheduleSave(): void {
  unsaved = true;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flushSave, AUTOSAVE_DELAY_MS);
}

function flushSave(): void {
  clearTimeout(saveTimer);
  if (!unsaved) return;
  unsaved = false;
  const film = useEditor.getState().film;
  if (!film) return;
  // Started synchronously (not chained) so a flush during page unload still opens its transaction.
  const write = saveFilm(film).catch((error: unknown) => {
    console.error('Autosave failed', error);
    useEditor.setState({ error: '변경 내용을 저장하지 못했어요' });
  });
  pendingSave = Promise.all([pendingSave, write]).then(() => undefined);
}

/** Flushes the debounced autosave and resolves once the open film is written. The library awaits it before listing. */
export function whenSaved(): Promise<void> {
  flushSave();
  return pendingSave;
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', flushSave);
  window.addEventListener('pagehide', flushSave);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushSave();
  });
}

// Dev only: a hot-replaced store would be a second, empty instance next to the one components already hold.
if (import.meta.hot) import.meta.hot.accept(() => window.location.reload());

const routeCache = new Map<string, LngLat[]>();
/** Geometries that are straight-line fallbacks; keyed by identity so notices follow a leg through undo/redo. */
const fallbackGeometries = new WeakSet<LngLat[]>();

interface RouteJob {
  controller: AbortController;
  key: string;
}
const inflightRoutes = new Map<string, RouteJob>();
let routeQueue: string[] = [];

function routeKey(mode: TravelMode, from: LngLat, to: LngLat): string {
  return `${mode}|${from[0]},${from[1]}|${to[0]},${to[1]}`;
}

function rememberRoute(key: string, geometry: LngLat[]): void {
  if (routeCache.size >= ROUTE_CACHE_LIMIT) routeCache.delete(routeCache.keys().next().value as string);
  routeCache.set(key, geometry);
}

function createLeg(from: Stop, to: Stop, providedGeometry?: LngLat[]): Leg {
  const mode = guessMode(distanceKm(from.lngLat, to.lngLat));
  const geometry =
    providedGeometry && providedGeometry.length >= 2 ? providedGeometry : routeCache.get(routeKey(mode, from.lngLat, to.lngLat));
  return {
    id: uid(),
    from: from.id,
    to: to.id,
    mode,
    vehicle: DEFAULT_VEHICLE[mode],
    geometry: geometry ?? [],
    status: geometry ? 'ok' : 'pending',
    duration: null,
    zoom: null,
    camera: 'auto',
  };
}

/** Drops a leg's route so it is requested again (or served from the session cache). */
function unrouted(leg: Leg, from: Stop, to: Stop): Leg {
  const cached = routeCache.get(routeKey(leg.mode, from.lngLat, to.lngLat));
  return cached ? { ...leg, geometry: cached, status: 'ok' } : { ...leg, geometry: [], status: 'pending' };
}

/** legs[i] connects stops[i] -> stops[i + 1]; legs whose (from, to) pair survives keep their object. */
function rebuildLegs(stops: Stop[], previousLegs: Leg[]): Leg[] {
  const count = Math.max(0, stops.length - 1);
  let changed = count !== previousLegs.length;
  let reusable: Map<string, Leg> | null = null;
  const legs = new Array<Leg>(count);
  for (let index = 0; index < count; index++) {
    const from = stops[index];
    const to = stops[index + 1];
    let leg: Leg | undefined = previousLegs[index];
    if (!leg || leg.from !== from.id || leg.to !== to.id) {
      reusable ??= new Map(previousLegs.map((existing) => [`${existing.from}>${existing.to}`, existing]));
      leg = reusable.get(`${from.id}>${to.id}`) ?? createLeg(from, to);
      changed = true;
    }
    legs[index] = leg;
  }
  return changed ? legs : previousLegs;
}

function noticesFor(film: Film, previous: Record<string, string>): Record<string, string> {
  let next: Record<string, string> | null = null;
  let count = 0;
  for (const leg of film.legs) {
    const notice = leg.status === 'error' ? ROUTE_FAILED_NOTICE : fallbackGeometries.has(leg.geometry) ? FALLBACK_NOTICE : null;
    if (!notice) continue;
    (next ??= {})[leg.id] = notice;
    count++;
  }
  if (!next) return NO_NOTICES;
  let unchanged = true;
  let previousCount = 0;
  for (const legId in previous) {
    previousCount++;
    if (next[legId] !== previous[legId]) unchanged = false;
  }
  return unchanged && previousCount === count ? previous : next;
}

/** Reconciles the routing queue with the open film: aborts stale requests, queues pending legs. */
function syncRouting(): void {
  const film = useEditor.getState().film;
  const pending = new Map<string, string>();
  if (film) {
    for (let index = 0; index < film.legs.length; index++) {
      const leg = film.legs[index];
      if (leg.status === 'pending') pending.set(leg.id, routeKey(leg.mode, film.stops[index].lngLat, film.stops[index + 1].lngLat));
    }
  }
  if (pending.size === 0 && inflightRoutes.size === 0 && routeQueue.length === 0) return;
  for (const [legId, job] of inflightRoutes) {
    if (pending.get(legId) === job.key) continue;
    job.controller.abort();
    inflightRoutes.delete(legId);
  }
  routeQueue = routeQueue.filter((legId) => pending.has(legId));
  for (const legId of pending.keys()) {
    if (!inflightRoutes.has(legId) && !routeQueue.includes(legId)) routeQueue.push(legId);
  }
  pumpRouting();
}

function pumpRouting(): void {
  while (inflightRoutes.size < MAX_CONCURRENT_ROUTES && routeQueue.length > 0) {
    const legId = routeQueue.shift() as string;
    const film = useEditor.getState().film;
    if (!film) return;
    const index = film.legs.findIndex((leg) => leg.id === legId);
    const leg = film.legs[index];
    if (!leg || leg.status !== 'pending') continue;
    const from = film.stops[index].lngLat;
    const to = film.stops[index + 1].lngLat;
    const key = routeKey(leg.mode, from, to);
    const controller = new AbortController();
    inflightRoutes.set(legId, { controller, key });
    routeLeg(from, to, leg.mode, controller.signal).then(
      (result) => settleRoute(legId, key, controller, result.geometry, result.fallback ? 'fallback' : 'ok'),
      (error: unknown) => {
        if (controller.signal.aborted) return;
        console.error('Routing failed', error);
        settleRoute(legId, key, controller, [from, to], 'error');
      },
    );
  }
}

/** Writes a routing result into the open film and every history snapshot that still waits for it, so it never becomes an undo step. */
function settleRoute(legId: string, key: string, controller: AbortController, geometry: LngLat[], outcome: 'ok' | 'fallback' | 'error'): void {
  if (inflightRoutes.get(legId)?.controller !== controller) return;
  inflightRoutes.delete(legId);
  if (outcome === 'ok') rememberRoute(key, geometry);
  if (outcome === 'fallback') fallbackGeometries.add(geometry);
  const status: LegStatus = outcome === 'error' ? 'error' : 'ok';

  const routedLegs = new Map<Leg, Leg>();
  const apply = (film: Film): Film => {
    const index = film.legs.findIndex((leg) => leg.id === legId);
    const leg = film.legs[index];
    if (!leg || leg.status !== 'pending') return film;
    if (routeKey(leg.mode, film.stops[index].lngLat, film.stops[index + 1].lngLat) !== key) return film;
    let routed = routedLegs.get(leg);
    if (!routed) {
      routed = { ...leg, geometry, status };
      routedLegs.set(leg, routed);
    }
    const legs = film.legs.slice();
    legs[index] = routed;
    return { ...film, legs };
  };

  const state = useEditor.getState();
  if (state.film) {
    for (let index = 0; index < history.past.length; index++) history.past[index] = apply(history.past[index]);
    for (let index = 0; index < history.future.length; index++) history.future[index] = apply(history.future[index]);
    const film = apply(state.film);
    if (film !== state.film) {
      const next: Partial<EditorState> = { film, legNotices: noticesFor(film, state.legNotices) };
      if (outcome === 'error') next.error = ROUTE_FAILED_NOTICE;
      useEditor.setState(next);
      scheduleSave();
    }
  }
  pumpRouting();
}

let sessionToken = 0;

function endSession(): void {
  sessionToken++;
  flushSave();
  for (const job of inflightRoutes.values()) job.controller.abort();
  inflightRoutes.clear();
  routeQueue = [];
  resetHistory();
}

/** Brings a stored film up to the current model: missing settings, leg/stop consistency, failed routes retried. */
function repairFilm(stored: Film): Film {
  let settings = stored.settings;
  for (const key in DEFAULT_SETTINGS) {
    if (key in settings) continue;
    settings = { ...DEFAULT_SETTINGS, ...stored.settings };
    break;
  }
  let legs = rebuildLegs(stored.stops, stored.legs);
  if (legs.some((leg) => leg.status === 'error')) {
    legs = legs.map((leg, index) => (leg.status === 'error' ? unrouted(leg, stored.stops[index], stored.stops[index + 1]) : leg));
  }
  return settings === stored.settings && legs === stored.legs ? stored : { ...stored, settings, legs };
}

function stopFromPlace(place: Place): Stop {
  const stop: Stop = { id: uid(), name: place.name, lngLat: place.lngLat, photoIds: [], pause: null, zoom: null };
  if (place.countryCode) stop.countryCode = place.countryCode.toUpperCase();
  if (place.countryName) stop.countryName = place.countryName;
  return stop;
}

export const useEditor = create<EditorState>()((set, get) => ({
  ...CLOSED_SESSION,

  async openFilm(id) {
    endSession();
    const token = sessionToken;
    set(CLOSED_SESSION);
    await pendingSave;
    const stored = await getFilm(id);
    if (token !== sessionToken) return;
    if (!stored) {
      set({ error: '영상을 찾을 수 없어요' });
      return;
    }
    const film = repairFilm(stored);
    set({ film, legNotices: noticesFor(film, NO_NOTICES) });
    syncRouting();
    if (film !== stored) scheduleSave();

    const photoIds = new Set<string>();
    for (const stop of film.stops) for (const photoId of stop.photoIds) photoIds.add(photoId);
    if (photoIds.size === 0) return;
    const records = await Promise.all(Array.from(photoIds, (photoId) => getPhoto(photoId).catch(() => undefined)));
    if (token !== sessionToken) return;
    const photos: Record<string, PhotoRecord> = { ...get().photos };
    for (const record of records) if (record) photos[record.id] = record;
    set({ photos });
  },

  async createFilm(name = '새 영상') {
    const film = newFilm(name);
    await saveFilm(film);
    return film.id;
  },

  closeFilm() {
    endSession();
    set(CLOSED_SESSION);
  },

  rename(name) {
    const film = get().film;
    if (!film || film.name === name) return;
    commit({ name }, 'rename');
  },

  addPlace(place, at) {
    const film = get().film;
    if (!film) return;
    const index = Math.min(Math.max(at ?? film.stops.length, 0), film.stops.length);
    const stops = film.stops.toSpliced(index, 0, stopFromPlace(place));
    commit({ stops, legs: rebuildLegs(stops, film.legs) }, null, { selection: { kind: 'stop', index } });
  },

  async addImported(imported, legGeometries, photos) {
    const token = sessionToken;
    if (!get().film || imported.length === 0) return;
    if (photos && photos.length > 0) await savePhotos(photos);
    const film = get().film;
    if (!film || token !== sessionToken) return;

    const existingCount = film.stops.length;
    const stops = film.stops.slice();
    for (const entry of imported) {
      stops.push({ id: uid(), name: entry.name, lngLat: entry.lngLat, countryCode: entry.countryCode, countryName: entry.countryName, photoIds: entry.photoIds, pause: null, zoom: null });
    }
    const legs = film.legs.slice();
    for (let index = Math.max(0, existingCount - 1); index < stops.length - 1; index++) {
      const importedIndex = index - existingCount;
      legs[index] = createLeg(stops[index], stops[index + 1], importedIndex >= 0 ? legGeometries?.[importedIndex] : undefined);
    }

    const extra: Partial<EditorState> = {};
    if (photos && photos.length > 0) {
      const nextPhotos = { ...get().photos };
      for (const photo of photos) nextPhotos[photo.id] = photo;
      extra.photos = nextPhotos;
    }
    commit({ stops, legs }, null, extra);
  },

  removeStop(index) {
    const { film, selection } = get();
    if (!film || !film.stops[index]) return;
    const stops = film.stops.toSpliced(index, 1);
    let nextSelection: Selection = null;
    if (selection?.kind === 'stop' && selection.index !== index) {
      nextSelection = selection.index > index ? { kind: 'stop', index: selection.index - 1 } : selection;
    }
    commit({ stops, legs: rebuildLegs(stops, film.legs) }, null, { selection: nextSelection });
  },

  moveStop(from, to) {
    const { film, selection } = get();
    if (!film || from === to || !film.stops[from] || !film.stops[to]) return;
    const selectedStop = selection?.kind === 'stop' ? film.stops[selection.index] : null;
    const stops = film.stops.slice();
    stops.splice(to, 0, stops.splice(from, 1)[0]);
    const nextSelection: Selection = selectedStop ? { kind: 'stop', index: stops.indexOf(selectedStop) } : null;
    commit({ stops, legs: rebuildLegs(stops, film.legs) }, null, { selection: nextSelection });
  },

  updateStop(index, patch) {
    const film = get().film;
    const stop = film?.stops[index];
    if (!film || !stop || !differs(stop, patch)) return;
    const stops = film.stops.slice();
    stops[index] = { ...stop, ...patch };
    const kind = `stop:${stop.id}:${Object.keys(patch).join()}`;
    const moved = patch.lngLat !== undefined && (patch.lngLat[0] !== stop.lngLat[0] || patch.lngLat[1] !== stop.lngLat[1]);
    if (!moved) {
      commit({ stops }, kind);
      return;
    }
    const legs = film.legs.slice();
    for (const legIndex of [index - 1, index]) {
      if (legs[legIndex]) legs[legIndex] = unrouted(legs[legIndex], stops[legIndex], stops[legIndex + 1]);
    }
    commit({ stops, legs }, kind);
  },

  updateLeg(index, patch) {
    const film = get().film;
    const leg = film?.legs[index];
    if (!film || !leg || !differs(leg, patch)) return;
    let next: Leg = { ...leg, ...patch };
    if (patch.mode !== undefined && patch.mode !== leg.mode) {
      next.vehicle = patch.vehicle ?? DEFAULT_VEHICLE[patch.mode];
      next = unrouted(next, film.stops[index], film.stops[index + 1]);
    }
    const legs = film.legs.slice();
    legs[index] = next;
    commit({ legs }, `leg:${leg.id}:${Object.keys(patch).join()}`);
  },

  rerouteLeg(index) {
    const state = get();
    const leg = state.film?.legs[index];
    if (!state.film || !leg) return;
    const legs = state.film.legs.slice();
    legs[index] = { ...leg, geometry: [], status: 'pending' };
    const film: Film = { ...state.film, legs };
    set({ film, legNotices: noticesFor(film, state.legNotices) });
    syncRouting();
    scheduleSave();
  },

  setSettings(patch) {
    const film = get().film;
    if (!film || !differs(film.settings, patch)) return;
    commit({ settings: { ...film.settings, ...patch } }, `settings:${Object.keys(patch).join()}`);
  },

  select(selection) {
    set({ selection });
  },

  setTab(tab) {
    set({ tab });
  },

  setPlaying(playing) {
    set(playing ? { playing, previewing: true } : { playing });
  },

  seek(time) {
    set({ time: Math.max(0, time), previewing: true });
  },

  stopPreview() {
    set({ playing: false, previewing: false, time: 0 });
  },

  undo() {
    const film = get().film;
    const previous = history.past.pop();
    if (!film || !previous) return;
    history.future.push(film);
    restore(previous);
  },

  redo() {
    const film = get().film;
    const next = history.future.pop();
    if (!film || !next) return;
    history.past.push(film);
    restore(next);
  },

  dismissError() {
    set({ error: null });
  },
}));
