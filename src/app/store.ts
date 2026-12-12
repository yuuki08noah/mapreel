// OWNER: editor-core agent (implements). Other UI code only imports `useEditor` and the types below.
import { create } from 'zustand';
import { DEFAULT_SETTINGS, DEFAULT_VEHICLE, guessMode, newFilm, normalizeFilm, uid, untitledFilmName } from '../core/defaults';
import type { Film, FilmSettings, Leg, LegStatus, LngLat, PhotoRecord, Stop, TravelMode } from '../core/types';
import { LANGUAGES, getLanguage, messagesFor, type Language } from '../i18n';
import type { Place } from '../services/geocode';
import type { ImportedStop } from '../services/importers';
import { flightArcPath } from '../services/geometry';
import { directPath, ROUTE_VERSION, routeLeg, type RoutedLeg } from '../services/routing';
import { deletePhotos, getFilm, getPhoto, saveFilm, savePhotos } from '../storage/db';
import { distanceKm, followsGreatCircle, samePath } from './geo';
import { inBothLanguages, storeMessages, type LegNotice, type LocalizedText } from './messages';
import { forgetLastFilm, rememberLastFilm } from './safety/lastFilm';

export type Tab = 'route' | 'style' | 'timing' | 'titles' | 'export';
export type Selection = { kind: 'stop'; index: number } | { kind: 'leg'; index: number } | null;
export type LegPatch = Partial<Pick<Leg, 'mode' | 'vehicle' | 'duration' | 'zoom' | 'camera'>>;
export type StopPatch = Partial<Pick<Stop, 'name' | 'lngLat' | 'pause' | 'zoom' | 'caption' | 'photoIds'>>;
export type SaveStatus = 'saved' | 'saving' | 'error';

export interface EditorState {
  film: Film | null;
  /** Photo metadata for the open film, by id. */
  photos: Record<string, PhotoRecord>;
  selection: Selection;
  tab: Tab;
  /** Preview playback. `time` is the playhead in seconds. */
  playing: boolean;
  /** Play was asked for while routes were still loading: playback starts by itself once every leg is routed. */
  waitingToPlay: boolean;
  time: number;
  /** True while the stage shows a timeline frame (playing or paused on a seek) instead of the editable overview. */
  previewing: boolean;
  canUndo: boolean;
  canRedo: boolean;
  /** Last user-facing error (routing/import), cleared by `dismissError`. Kept in both languages; shown in the current one. */
  error: LocalizedText | null;
  /** Why a leg's route is approximate or missing, by leg id. Derived from the legs, never stored on its own. */
  legNotices: Record<string, LegNotice>;
  /** Id of the leg whose route is being drawn by hand on the stage, or null. Session-only. */
  drawingLegId: string | null;
  /** Id of the leg whose route is being edited through via points on the stage, or null. Session-only. */
  routeEditLegId: string | null;
  /** Whether the open film's latest edit has reached browser storage. `error`: the write failed and is retried. */
  saveStatus: SaveStatus;
  /** When the open film was last written in this session, or null before its first write. */
  lastSavedAt: number | null;

  openFilm(id: string): Promise<void>;
  /** Without a name the film is named after its route ("Seoul → Busan") until `rename`. */
  createFilm(name?: string): Promise<string>;
  closeFilm(): void;
  /** Ends automatic naming. */
  rename(name: string): void;

  /** Inserts a stop (end by default) and (re)routes the affected legs. */
  addPlace(place: Place, at?: number): void;
  /** Appends imported stops; optional pre-routed geometries for the new legs between them.
   *  `session` is the `editorSession()` the import started in: a result that arrives after the film was closed is dropped.
   *  Resolves to whether the stops were added. */
  addImported(stops: ImportedStop[], legGeometries?: (Stop['lngLat'][] | undefined)[], photos?: PhotoRecord[], session?: number): Promise<boolean>;
  removeStop(index: number): void;
  moveStop(from: number, to: number): void;
  updateStop(index: number, patch: StopPatch): void;
  /** Changing `mode` re-routes the leg through its via points, ends its automatic mode and resets vehicle to the mode
   *  default unless `vehicle` is also given. On a hand-drawn leg that replaces the drawing with a route. */
  updateLeg(index: number, patch: LegPatch): void;
  /** Requests the route again after a fallback or failure. Not an undo step. Hand-drawn legs are left alone. */
  rerouteLeg(index: number): void;
  /** `rerouteLeg` for every leg drawn as a straight line because no route was found. */
  rerouteStraightLegs(): void;
  /** Enters drawing mode for a leg and leaves preview. */
  startDrawing(index: number): void;
  cancelDrawing(): void;
  /** Replaces a leg's route with a hand-drawn path through `vertices` (the leg's stops are added as endpoints).
   *  Mode and vehicle stay as they are; the leg is never routed again until its mode changes or its route is edited
   *  or reset. Via points go. One undo step. */
  drawLeg(index: number, vertices: LngLat[]): void;
  /** Shows a leg's route for editing on the stage and leaves preview and drawing. A hand-drawn leg turns back into a found
   *  route without via points, as one undo step. */
  startRouteEditing(index: number): void;
  stopRouteEditing(): void;
  /** Puts a via point into the leg's route at `insertAt` (0 = right after the leg's first stop) and finds the route through
   *  it again. One undo step; a hand-drawn leg loses its drawing. */
  addVia(legIndex: number, insertAt: number, lngLat: LngLat): void;
  moveVia(legIndex: number, viaIndex: number, lngLat: LngLat): void;
  removeVia(legIndex: number, viaIndex: number): void;
  /** Drops the leg's via points and hand drawing and finds its automatic route again. One undo step. */
  resetRoute(legIndex: number): void;
  /** Stores the photos, then appends them to the stop. One undo step. */
  addStopPhotos(index: number, photos: PhotoRecord[]): Promise<void>;
  /** Takes a photo off a stop. The stored photo stays, so undo can bring it back. */
  removeStopPhoto(index: number, photoId: string): void;
  moveStopPhoto(index: number, from: number, to: number): void;
  setSettings(patch: Partial<FilmSettings>): void;

  select(sel: Selection): void;
  setTab(tab: Tab): void;
  /** Starting playback enters preview. While routes are still loading it waits for them instead (`waitingToPlay`);
   *  asking again while waiting cancels, so the play button and Space keep toggling. Stopping cancels a wait too. */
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
const SAVE_RETRY_DELAY_MS = 5000;
const DRAFT_KEY_PREFIX = 'mapreel:draft:';
const MAX_CONCURRENT_ROUTES = 3;
const ROUTE_CACHE_LIMIT = 256;
// Past the 60 s a routing provider rests after a timeout or refusal; any sooner and the retry falls back without asking.
const STRAIGHT_LEG_RETRY_DELAY_MS = 65_000;
/** Shortest straight hop an automatic leg flies when its own mode found no way; shorter ones keep a straight line. */
const MIN_FLIGHT_KM = 80;

const NO_PHOTOS: Record<string, PhotoRecord> = {};
const NO_NOTICES: Record<string, LegNotice> = {};

const CLOSED_SESSION = {
  film: null,
  photos: NO_PHOTOS,
  selection: null,
  tab: 'route',
  playing: false,
  waitingToPlay: false,
  time: 0,
  previewing: false,
  canUndo: false,
  canRedo: false,
  error: null,
  legNotices: NO_NOTICES,
  drawingLegId: null,
  routeEditLegId: null,
  saveStatus: 'saved',
  lastSavedAt: null,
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
  if (patch.stops && film.autoName) film.name = routeName(film.stops);
  const next: Partial<EditorState> = extra ?? {};
  next.film = film;
  next.canUndo = true;
  next.canRedo = false;
  if (patch.legs) {
    next.legNotices = noticesFor(film, state.legNotices);
    // Drawing mode ends when its leg is no longer there to draw (a stop was removed, the order changed).
    if (state.drawingLegId && next.drawingLegId === undefined && !film.legs.some((leg) => leg.id === state.drawingLegId)) next.drawingLegId = null;
    if (state.routeEditLegId && next.routeEditLegId === undefined && !film.legs.some((leg) => leg.id === state.routeEditLegId)) next.routeEditLegId = null;
  }
  useEditor.setState(next);
  if (patch.legs) {
    syncRouting();
    syncPlayback();
  }
  scheduleSave();
}

function restore(film: Film): void {
  const state = useEditor.getState();
  history.lastKind = null;
  useEditor.setState({
    film,
    canUndo: history.past.length > 0,
    canRedo: history.future.length > 0,
    selection: state.film ? followSelection(state.selection, state.film, film) : null,
    legNotices: noticesFor(film, state.legNotices),
    drawingLegId: film.legs.some((leg) => leg.id === state.drawingLegId) ? state.drawingLegId : null,
    routeEditLegId: film.legs.some((leg) => leg.id === state.routeEditLegId) ? state.routeEditLegId : null,
  });
  syncRouting();
  syncPlayback();
  scheduleSave();
}

/** The same stop or leg in another version of the film, found by id: after an undo an index may point at a different item. */
function followSelection(selection: Selection, from: Film, to: Film): Selection {
  if (!selection) return null;
  const selectedId = (selection.kind === 'stop' ? from.stops : from.legs)[selection.index]?.id;
  const index = selectedId === undefined ? -1 : (selection.kind === 'stop' ? to.stops : to.legs).findIndex((item) => item.id === selectedId);
  if (index < 0) return null;
  return index === selection.index ? selection : { kind: selection.kind, index };
}

function differs<T extends object>(target: T, patch: Partial<T>): boolean {
  for (const key in patch) if (!Object.is(patch[key], target[key])) return true;
  return false;
}

let saveTimer: ReturnType<typeof setTimeout> | undefined;
/** Latest version of a film that IndexedDB has not confirmed yet. Held here, not in the store, so it outlives closing the film. */
let unsavedFilm: Film | null = null;
/** Version whose write is in flight, so a second flush does not write it twice. */
let writingFilm: Film | null = null;
let pendingSave: Promise<void> = Promise.resolve();

function draftStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** The film with its routed paths left out, to be requested again on open. Stops, settings and hand drawings stay. */
function withoutRoutes(film: Film): Film {
  return { ...film, legs: film.legs.map((leg) => (leg.drawn || leg.geometry.length === 0 ? leg : awaitingRoute(leg))) };
}

/** Synchronous copy for the moments IndexedDB cannot be trusted to finish: page unload and a failed write. */
function keepDraft(film: Film): void {
  const storage = draftStorage();
  if (!storage) return;
  try {
    storage.setItem(DRAFT_KEY_PREFIX + film.id, JSON.stringify(film));
    return;
  } catch {
    // Most likely the storage quota: routes are the bulk of a film and the only part that can be fetched again.
  }
  try {
    storage.setItem(DRAFT_KEY_PREFIX + film.id, JSON.stringify(withoutRoutes(film)));
  } catch (error) {
    console.warn('Could not keep a draft of the film', error);
  }
}

function discardDraft(filmId: string): void {
  try {
    draftStorage()?.removeItem(DRAFT_KEY_PREFIX + filmId);
  } catch {
    // Storage is unavailable, so there is no draft to discard either.
  }
}

/** The draft of a film when it holds edits newer than what IndexedDB has; stale and unreadable drafts are dropped. */
function takeNewerDraft(stored: Film): Film | null {
  const key = DRAFT_KEY_PREFIX + stored.id;
  try {
    const text = draftStorage()?.getItem(key);
    if (!text) return null;
    const draft = JSON.parse(text) as Film;
    if (draft.id === stored.id && draft.updatedAt > stored.updatedAt && Array.isArray(draft.stops) && Array.isArray(draft.legs)) return normalizeFilm(draft);
  } catch (error) {
    console.warn('Could not read the film draft', error);
  }
  discardDraft(stored.id);
  return null;
}

function scheduleSave(): void {
  const state = useEditor.getState();
  unsavedFilm = state.film;
  if (state.film && state.saveStatus !== 'saving') useEditor.setState({ saveStatus: 'saving' });
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flushSave, AUTOSAVE_DELAY_MS);
}

/** Shows how a write is going, unless the film it belongs to is no longer the open one. */
function reportSave(filmId: string, saveStatus: SaveStatus): void {
  const state = useEditor.getState();
  if (state.film?.id !== filmId) return;
  if (saveStatus === 'saved') useEditor.setState({ saveStatus, lastSavedAt: Date.now() });
  else if (saveStatus === 'error') useEditor.setState({ saveStatus, error: inBothLanguages(storeMessages, (messages) => messages.saveFailed) });
  else if (state.saveStatus !== saveStatus) useEditor.setState({ saveStatus });
}

function flushSave(): void {
  clearTimeout(saveTimer);
  const film = unsavedFilm;
  if (!film || film === writingFilm) return;
  writingFilm = film;
  reportSave(film.id, 'saving');
  // Started synchronously (not chained) so a flush during page unload still opens its transaction.
  const write = saveFilm(film).then(
    () => {
      if (writingFilm === film) writingFilm = null;
      // A newer edit made while this one was being written stays unsaved until its own write lands.
      if (unsavedFilm === film) unsavedFilm = null;
      if (film.id === lastOpenedFilmId) rememberLastFilm(film);
      if (unsavedFilm?.id === film.id) return;
      discardDraft(film.id);
      reportSave(film.id, 'saved');
    },
    (error: unknown) => {
      console.error('Autosave failed', error);
      if (writingFilm === film) writingFilm = null;
      // Another film may have been opened and edited since; the failed version must stay recoverable either way.
      keepDraft(unsavedFilm?.id === film.id ? unsavedFilm : film);
      reportSave(film.id, 'error');
      if (unsavedFilm) {
        clearTimeout(saveTimer);
        saveTimer = setTimeout(flushSave, SAVE_RETRY_DELAY_MS);
      }
    },
  );
  pendingSave = Promise.all([pendingSave, write]).then(() => undefined);
}

/** Flushes the debounced autosave and resolves once the writes settle, whether or not they succeeded. The library awaits it before listing. */
export function whenSaved(): Promise<void> {
  flushSave();
  return pendingSave;
}

/** Like `whenSaved`, and tells how it went: false when the latest version could not be written. It then stays queued
 *  for a retry and is kept as a draft, so callers can warn before the user leaves. */
export function saveNow(): Promise<boolean> {
  flushSave();
  return pendingSave.then(() => unsavedFilm === null);
}

/** Films as they were last edited: a draft that outlived a closed page replaces the stored version and is written back.
 *  Returns `films` itself when there was nothing to recover. */
export function recoverDrafts(films: Film[]): Film[] {
  let recovered: Film[] | null = null;
  for (let index = 0; index < films.length; index++) {
    const draft = takeNewerDraft(films[index]);
    if (!draft) continue;
    (recovered ??= films.slice())[index] = draft;
    saveFilm(draft).then(
      () => {
        if (unsavedFilm?.id !== draft.id) discardDraft(draft.id);
      },
      (error: unknown) => console.warn('Could not store a recovered draft', error),
    );
  }
  return recovered ?? films;
}

/** Drops what is kept outside the database for a film that was deleted. */
export function forgetFilm(filmId: string): void {
  discardDraft(filmId);
  forgetLastFilm(filmId);
}

/** Changes whenever a film is opened or closed. Async work that will edit the film captures it first and gives up if it moved on. */
export function editorSession(): number {
  return sessionToken;
}

/** The page may be discarded before IndexedDB commits, so the unsaved version is first copied where a reload can find it. */
function saveBeforeLeaving(): void {
  if (unsavedFilm) keepDraft(unsavedFilm);
  flushSave();
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', saveBeforeLeaving);
  window.addEventListener('pagehide', saveBeforeLeaving);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') saveBeforeLeaving();
  });
}

// Dev only: a hot-replaced store would be a second, empty instance next to the one components already hold.
if (import.meta.hot) import.meta.hot.accept(() => window.location.reload());

const routeCache = new Map<string, LngLat[]>();

interface RouteJob {
  controller: AbortController;
  key: string;
}
const inflightRoutes = new Map<string, RouteJob>();
let routeQueue: string[] = [];

function routeKey(mode: TravelMode, from: LngLat, to: LngLat, via?: readonly LngLat[]): string {
  let key = `${mode}|${from[0]},${from[1]}|${to[0]},${to[1]}`;
  if (via) for (const point of via) key += `|${point[0]},${point[1]}`;
  return key;
}

function rememberRoute(key: string, geometry: LngLat[]): void {
  if (routeCache.size >= ROUTE_CACHE_LIMIT) routeCache.delete(routeCache.keys().next().value as string);
  routeCache.set(key, geometry);
}

/** A new leg, its travel mode picked automatically from its two stops. */
function createLeg(from: Stop, to: Stop, providedGeometry?: LngLat[]): Leg {
  const mode = guessMode(distanceKm(from.lngLat, to.lngLat), from.hub, to.hub);
  const provided = providedGeometry && providedGeometry.length >= 2 ? providedGeometry : null;
  const cached = provided ? undefined : routeCache.get(routeKey(mode, from.lngLat, to.lngLat));
  const geometry = provided ?? cached;
  const leg: Leg = {
    id: uid(),
    from: from.id,
    to: to.id,
    mode,
    modeAuto: true,
    vehicle: DEFAULT_VEHICLE[mode],
    geometry: geometry ?? [],
    status: geometry ? 'ok' : 'pending',
    duration: null,
    zoom: null,
    camera: 'auto',
  };
  if (cached) leg.routeVersion = ROUTE_VERSION;
  return leg;
}

/** An automatic leg whose stop moved, with the mode picked again for where its stops are now. */
function withAutoMode(leg: Leg, from: Stop, to: Stop): Leg {
  const mode = guessMode(distanceKm(from.lngLat, to.lngLat), from.hub, to.hub);
  return mode === leg.mode ? leg : { ...leg, mode, vehicle: DEFAULT_VEHICLE[mode] };
}

/** An automatically picked mode that found no way of its own, swapped for one that suits the route it got: a train with
 *  no railway goes by road on that route, and a train or boat left with a straight line flies instead, unless the hop is
 *  too short to fly, where a train keeps the straight line. Returns `leg` itself when nothing is swapped. */
function withSubstituteMode(leg: Leg, substitute: NonNullable<RoutedLeg['substitute']>, from: Stop, to: Stop): Leg {
  let mode: TravelMode | null = null;
  if (substitute === 'road') mode = leg.mode === 'train' ? 'drive' : null;
  else if (distanceKm(from.lngLat, to.lngLat) >= MIN_FLIGHT_KM) mode = leg.mode === 'train' || leg.mode === 'sea' ? 'flight' : null;
  else mode = leg.mode === 'train' ? 'line' : null;
  if (!mode) return leg;
  const swapped: Leg = { ...leg, mode, vehicle: DEFAULT_VEHICLE[mode] };
  if (mode === 'flight') swapped.geometry = directPath(from.lngLat, to.lngLat, 'flight', leg.via);
  delete swapped.fallback;
  return swapped;
}

function awaitingRoute(leg: Leg): Leg {
  const pending: Leg = { ...leg, geometry: [], status: 'pending' };
  delete pending.fallback;
  delete pending.routeVersion;
  return pending;
}

/** Drops a leg's route (and a hand drawing) so it is requested again through its via points, or served from the session cache. */
function unrouted(leg: Leg, from: Stop, to: Stop): Leg {
  const cached = routeCache.get(routeKey(leg.mode, from.lngLat, to.lngLat, leg.via));
  const next: Leg = cached ? { ...leg, geometry: cached, status: 'ok', routeVersion: ROUTE_VERSION } : awaitingRoute(leg);
  delete next.drawn;
  delete next.fallback;
  return next;
}

/** The leg routed again through `via`, which replaces its via points; an empty list leaves the route automatic. */
function routedVia(leg: Leg, via: LngLat[], from: Stop, to: Stop): Leg {
  const next: Leg = { ...leg, via };
  if (via.length === 0) delete next.via;
  return unrouted(next, from, to);
}

/** Routes a leg of the open film again through `via`. One undo step. */
function commitVia(legIndex: number, via: LngLat[]): void {
  const film = useEditor.getState().film;
  const leg = film?.legs[legIndex];
  if (!film || !leg) return;
  const legs = film.legs.slice();
  legs[legIndex] = routedVia(leg, via, film.stops[legIndex], film.stops[legIndex + 1]);
  commit({ legs }, null);
}

/** A leg shown as a straight line because routing found no path for it, or failed. */
function isStraightStandIn(leg: Leg): boolean {
  return !leg.drawn && (leg.fallback === true || leg.status === 'error');
}

/** "Finding routes 2/4" while any leg still waits for its route, otherwise null. Playback and export wait until then. */
export function routeSearchLabel(film: Film | null, language: Language = getLanguage()): string | null {
  if (!film) return null;
  let pending = 0;
  for (const leg of film.legs) if (leg.status === 'pending') pending++;
  return pending === 0 ? null : messagesFor(storeMessages, language).findingRoutes(film.legs.length - pending, film.legs.length);
}

/** How many legs are drawn as a straight line because no route was found for them. */
export function straightLegCount(film: Film | null): number {
  let count = 0;
  for (const leg of film?.legs ?? []) if (isStraightStandIn(leg)) count++;
  return count;
}

/** A hand-drawn leg keeps its path when one of its stops moves; only the ends follow the stops. */
function reanchored(leg: Leg, from: Stop, to: Stop): Leg {
  const geometry = leg.geometry.slice();
  geometry[0] = from.lngLat;
  geometry[geometry.length - 1] = to.lngLat;
  return { ...leg, geometry };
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

function noticesFor(film: Film, previous: Record<string, LegNotice>): Record<string, LegNotice> {
  let next: Record<string, LegNotice> | null = null;
  let count = 0;
  for (const leg of film.legs) {
    const notice: LegNotice | null = leg.status === 'error' ? 'routeFailed' : leg.fallback ? 'straightFallback' : null;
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

/** Reconciles the routing queue with the open film: aborts stale requests, queues pending legs. Hand-drawn legs are never routed. */
function syncRouting(): void {
  const film = useEditor.getState().film;
  const pending = new Map<string, string>();
  if (film) {
    for (let index = 0; index < film.legs.length; index++) {
      const leg = film.legs[index];
      if (leg.status === 'pending' && !leg.drawn) pending.set(leg.id, routeKey(leg.mode, film.stops[index].lngLat, film.stops[index + 1].lngLat, leg.via));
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

/** Playback never runs over a leg whose route is still loading: it waits instead, and goes on by itself once every leg is routed. */
function syncPlayback(): void {
  const state = useEditor.getState();
  if (!state.film) return;
  const pending = state.film.legs.some((leg) => leg.status === 'pending');
  if (pending && state.playing) useEditor.setState({ playing: false, waitingToPlay: true });
  else if (!pending && state.waitingToPlay) useEditor.setState({ waitingToPlay: false, playing: true, previewing: true, drawingLegId: null, routeEditLegId: null });
}

/** Sends the legs `retry` picks back to routing. Not an undo step; hand-drawn legs are never routed. */
function routeAgain(retry: (leg: Leg, index: number) => boolean): void {
  const state = useEditor.getState();
  const current = state.film;
  if (!current) return;
  let legs: Leg[] | null = null;
  for (let index = 0; index < current.legs.length; index++) {
    const leg = current.legs[index];
    if (!leg.drawn && retry(leg, index)) (legs ??= current.legs.slice())[index] = awaitingRoute(leg);
  }
  if (!legs) return;
  const film: Film = { ...current, legs };
  useEditor.setState({ film, legNotices: noticesFor(film, state.legNotices) });
  syncRouting();
  syncPlayback();
  scheduleSave();
}

function pumpRouting(): void {
  while (inflightRoutes.size < MAX_CONCURRENT_ROUTES && routeQueue.length > 0) {
    const legId = routeQueue.shift() as string;
    const film = useEditor.getState().film;
    if (!film) return;
    const index = film.legs.findIndex((leg) => leg.id === legId);
    const leg = film.legs[index];
    if (!leg || leg.status !== 'pending' || leg.drawn) continue;
    const from = film.stops[index].lngLat;
    const to = film.stops[index + 1].lngLat;
    const key = routeKey(leg.mode, from, to, leg.via);
    const controller = new AbortController();
    inflightRoutes.set(legId, { controller, key });
    routeLeg(from, to, leg.mode, controller.signal, leg.via).then(
      (result) => settleRoute(legId, key, controller, result.geometry, result.fallback ? 'fallback' : 'ok', result.substitute),
      (error: unknown) => {
        if (controller.signal.aborted) return;
        console.error('Routing failed', error);
        settleRoute(legId, key, controller, leg.via ? [from, ...leg.via, to] : [from, to], 'error');
      },
    );
  }
}

/** Writes a routing result into the open film and every history snapshot that still waits for it, so it never becomes an
 *  undo step. An automatic mode that had to fall back on `substitute` is swapped for one that suits it, the same way. */
function settleRoute(
  legId: string,
  key: string,
  controller: AbortController,
  geometry: LngLat[],
  outcome: 'ok' | 'fallback' | 'error',
  substitute?: RoutedLeg['substitute'],
): void {
  if (inflightRoutes.get(legId)?.controller !== controller) return;
  inflightRoutes.delete(legId);
  // A stand-in is not the mode's own route: another leg of that mode must ask again rather than take it from here.
  if (outcome === 'ok' && !substitute) rememberRoute(key, geometry);
  const status: LegStatus = outcome === 'error' ? 'error' : 'ok';

  const routedLegs = new Map<Leg, Leg>();
  const apply = (film: Film): Film => {
    const index = film.legs.findIndex((leg) => leg.id === legId);
    const leg = film.legs[index];
    if (!leg || leg.status !== 'pending' || leg.drawn) return film;
    if (routeKey(leg.mode, film.stops[index].lngLat, film.stops[index + 1].lngLat, leg.via) !== key) return film;
    let routed = routedLegs.get(leg);
    if (!routed) {
      routed = { ...leg, geometry, status };
      if (outcome !== 'error') routed.routeVersion = ROUTE_VERSION;
      if (outcome === 'fallback') routed.fallback = true;
      if (leg.modeAuto && substitute) routed = withSubstituteMode(routed, substitute, film.stops[index], film.stops[index + 1]);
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
      if (outcome === 'error') next.error = inBothLanguages(storeMessages, (messages) => messages.routeFailed);
      useEditor.setState(next);
      syncPlayback();
      scheduleSave();
    }
  }
  pumpRouting();
}

let sessionToken = 0;
/** The film the landing page and the library offer to resume; its stored name follows later saves even after it is closed. */
let lastOpenedFilmId: string | null = null;
let straightLegRetryTimer: ReturnType<typeof setTimeout> | undefined;

function endSession(): void {
  sessionToken++;
  clearTimeout(straightLegRetryTimer);
  flushSave();
  for (const job of inflightRoutes.values()) job.controller.abort();
  inflightRoutes.clear();
  routeQueue = [];
  resetHistory();
}

/** A second try for straight legs while the film stays open; put off while it plays, so the film does not stop to wait for it. */
function retryStraightLegsLater(): void {
  straightLegRetryTimer = setTimeout(() => {
    if (useEditor.getState().playing) retryStraightLegsLater();
    else routeAgain(isStraightStandIn);
  }, STRAIGHT_LEG_RETRY_DELAY_MS);
}

/** Names a film kept, unless the user renamed it, from before films were named after their route. */
const LEGACY_DEFAULT_NAMES = new Set(LANGUAGES.flatMap(({ value }) => [untitledFilmName(value), storeMessages[value].legacyUntitled]));

/** "Seoul → Busan", "Seoul → Tokyo + 3 more", in `language`. A trip that ends where it began is named after its last stop before the return. */
export function routeName(stops: readonly Pick<Stop, 'name'>[], language: Language = getLanguage()): string {
  let count = stops.length;
  if (count === 0) return untitledFilmName(language);
  const origin = stops[0].name;
  if (count > 2 && stops[count - 1].name === origin) count--;
  if (count === 1) return origin;
  return messagesFor(storeMessages, language).routeName(origin, stops[count - 1].name, count - 2);
}

/** The film under its route name while its name is still automatic; returns `film` itself when nothing changes.
 *  A film from before automatic naming counts when it kept the default name. A name made in the other interface language
 *  stays until the stops next change, so switching languages renames nothing by itself. */
export function withAutoName(film: Film): Film {
  if (!(film.autoName ?? LEGACY_DEFAULT_NAMES.has(film.name))) return film;
  if (film.autoName && LANGUAGES.some(({ value }) => film.name === routeName(film.stops, value))) return film;
  return { ...film, name: routeName(film.stops), autoName: true };
}

/** A leg as the current build makes it: straight stand-ins are routed again, and so is what older builds routed differently —
 *  boats on the great circle, trains by road, flights on an arc through closed airspace (redrawn here, no routing needed).
 *  A path none of those builds made, a track imported from a file, stays. */
function repairedLeg(leg: Leg, from: Stop, to: Stop): Leg {
  if (isStraightStandIn(leg)) return unrouted(leg, from, to);
  if (leg.drawn || leg.status !== 'ok' || (leg.routeVersion ?? 0) >= ROUTE_VERSION) return leg;
  switch (leg.mode) {
    case 'sea':
      return followsGreatCircle(leg.geometry, from.lngLat, to.lngLat) ? unrouted(leg, from, to) : leg;
    case 'train':
      return unrouted(leg, from, to);
    case 'flight': {
      const generated = followsGreatCircle(leg.geometry, from.lngLat, to.lngLat) || samePath(leg.geometry, flightArcPath(from.lngLat, to.lngLat));
      return generated ? { ...leg, geometry: directPath(from.lngLat, to.lngLat, 'flight', leg.via), routeVersion: ROUTE_VERSION } : leg;
    }
    default:
      return leg;
  }
}

/** Brings a stored film up to the current model: missing settings, leg/stop consistency, straight legs retried, flight arcs, automatic name. */
function repairFilm(stored: Film): Film {
  let settings = stored.settings;
  for (const key in DEFAULT_SETTINGS) {
    if (key in settings) continue;
    settings = { ...DEFAULT_SETTINGS, ...stored.settings };
    break;
  }
  let legs = rebuildLegs(stored.stops, stored.legs);
  const repaired = legs.map((leg, index) => repairedLeg(leg, stored.stops[index], stored.stops[index + 1]));
  if (repaired.some((leg, index) => leg !== legs[index])) legs = repaired;
  return withAutoName(settings === stored.settings && legs === stored.legs ? stored : { ...stored, settings, legs });
}

function stopFromPlace(place: Place): Stop {
  const stop: Stop = { id: uid(), name: place.name, lngLat: place.lngLat, photoIds: [], pause: null, zoom: null };
  if (place.countryCode) stop.countryCode = place.countryCode.toUpperCase();
  if (place.countryName) stop.countryName = place.countryName;
  if (place.hub) stop.hub = place.hub;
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
      forgetLastFilm(id);
      set({ error: inBothLanguages(storeMessages, (messages) => messages.videoNotFound) });
      return;
    }
    const film = repairFilm(takeNewerDraft(stored) ?? stored);
    lastOpenedFilmId = film.id;
    rememberLastFilm(film);
    set({ film, legNotices: noticesFor(film, NO_NOTICES) });
    syncRouting();
    retryStraightLegsLater();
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

  async createFilm(name) {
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
    commit({ name, autoName: false }, 'rename');
  },

  addPlace(place, at) {
    const film = get().film;
    if (!film) return;
    const index = Math.min(Math.max(at ?? film.stops.length, 0), film.stops.length);
    const stops = film.stops.toSpliced(index, 0, stopFromPlace(place));
    commit({ stops, legs: rebuildLegs(stops, film.legs) }, null, { selection: { kind: 'stop', index } });
  },

  async addImported(imported, legGeometries, photos, session = sessionToken) {
    if (session !== sessionToken || !get().film || imported.length === 0) return false;
    if (photos && photos.length > 0) {
      await savePhotos(photos);
      if (session !== sessionToken) {
        // The film was closed while the photos were being stored: nothing will ever reference them.
        void deletePhotos(photos.map((photo) => photo.id)).catch((error: unknown) => console.warn('Could not discard photos of a cancelled import', error));
        return false;
      }
    }
    const film = get().film;
    if (!film) return false;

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
    return true;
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
      const leg = legs[legIndex];
      if (!leg) continue;
      const from = stops[legIndex];
      const to = stops[legIndex + 1];
      legs[legIndex] = leg.drawn ? reanchored(leg, from, to) : unrouted(leg.modeAuto ? withAutoMode(leg, from, to) : leg, from, to);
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
      delete next.modeAuto;
      next = unrouted(next, film.stops[index], film.stops[index + 1]);
    }
    const legs = film.legs.slice();
    legs[index] = next;
    commit({ legs }, `leg:${leg.id}:${Object.keys(patch).join()}`);
  },

  rerouteLeg(index) {
    routeAgain((_, legIndex) => legIndex === index);
  },

  rerouteStraightLegs() {
    routeAgain(isStraightStandIn);
  },

  startDrawing(index) {
    const leg = get().film?.legs[index];
    if (!leg) return;
    set({ drawingLegId: leg.id, routeEditLegId: null, selection: { kind: 'leg', index }, playing: false, waitingToPlay: false, previewing: false, time: 0 });
  },

  cancelDrawing() {
    if (get().drawingLegId !== null) set({ drawingLegId: null });
  },

  drawLeg(index, vertices) {
    const { film, drawingLegId } = get();
    const leg = film?.legs[index];
    if (!film || !leg) return;
    const drawn: Leg = { ...leg, geometry: [film.stops[index].lngLat, ...vertices, film.stops[index + 1].lngLat], status: 'ok', drawn: true };
    delete drawn.fallback;
    delete drawn.via;
    const legs = film.legs.slice();
    legs[index] = drawn;
    commit({ legs }, null, drawingLegId === leg.id ? { drawingLegId: null } : undefined);
  },

  startRouteEditing(index) {
    const film = get().film;
    const leg = film?.legs[index];
    if (!film || !leg) return;
    const editing: Partial<EditorState> = { routeEditLegId: leg.id, drawingLegId: null, selection: { kind: 'leg', index }, playing: false, waitingToPlay: false, previewing: false, time: 0 };
    if (!leg.drawn) {
      set(editing);
      return;
    }
    const legs = film.legs.slice();
    legs[index] = routedVia(leg, [], film.stops[index], film.stops[index + 1]);
    commit({ legs }, null, editing);
  },

  stopRouteEditing() {
    if (get().routeEditLegId !== null) set({ routeEditLegId: null });
  },

  addVia(legIndex, insertAt, lngLat) {
    const leg = get().film?.legs[legIndex];
    if (!leg) return;
    const via = leg.drawn ? [] : (leg.via ?? []);
    commitVia(legIndex, via.toSpliced(Math.min(Math.max(insertAt, 0), via.length), 0, lngLat));
  },

  moveVia(legIndex, viaIndex, lngLat) {
    const via = get().film?.legs[legIndex]?.via;
    const current = via?.[viaIndex];
    if (!via || !current || (current[0] === lngLat[0] && current[1] === lngLat[1])) return;
    commitVia(legIndex, via.with(viaIndex, lngLat));
  },

  removeVia(legIndex, viaIndex) {
    const via = get().film?.legs[legIndex]?.via;
    if (!via?.[viaIndex]) return;
    commitVia(legIndex, via.toSpliced(viaIndex, 1));
  },

  resetRoute(legIndex) {
    const leg = get().film?.legs[legIndex];
    if (!leg || (!leg.drawn && !leg.via)) return;
    commitVia(legIndex, []);
  },

  async addStopPhotos(index, added) {
    const session = sessionToken;
    const stopId = get().film?.stops[index]?.id;
    if (stopId === undefined || added.length === 0) return;
    await savePhotos(added);
    const film = get().film;
    const stopIndex = film && session === sessionToken ? film.stops.findIndex((stop) => stop.id === stopId) : -1;
    if (!film || stopIndex < 0) {
      // The stop went away while the photos were being stored: nothing will ever reference them.
      void deletePhotos(added.map((photo) => photo.id)).catch((error: unknown) => console.warn('Could not discard photos of a removed stop', error));
      return;
    }
    const stop = film.stops[stopIndex];
    const stops = film.stops.slice();
    stops[stopIndex] = { ...stop, photoIds: [...stop.photoIds, ...added.map((photo) => photo.id)] };
    const photos = { ...get().photos };
    for (const photo of added) photos[photo.id] = photo;
    commit({ stops }, null, { photos });
  },

  removeStopPhoto(index, photoId) {
    const film = get().film;
    const stop = film?.stops[index];
    if (!film || !stop || !stop.photoIds.includes(photoId)) return;
    const stops = film.stops.slice();
    stops[index] = { ...stop, photoIds: stop.photoIds.filter((id) => id !== photoId) };
    commit({ stops }, null);
  },

  moveStopPhoto(index, from, to) {
    const film = get().film;
    const stop = film?.stops[index];
    if (!film || !stop || from === to || stop.photoIds[from] === undefined || stop.photoIds[to] === undefined) return;
    const photoIds = stop.photoIds.slice();
    photoIds.splice(to, 0, photoIds.splice(from, 1)[0]);
    const stops = film.stops.slice();
    stops[index] = { ...stop, photoIds };
    commit({ stops }, null);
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
    const { film, waitingToPlay } = get();
    if (!playing) set({ playing: false, waitingToPlay: false });
    else if (film?.legs.some((leg) => leg.status === 'pending')) set({ waitingToPlay: !waitingToPlay });
    else set({ playing: true, waitingToPlay: false, previewing: true, drawingLegId: null, routeEditLegId: null });
  },

  seek(time) {
    set({ time: Math.max(0, time), waitingToPlay: false, previewing: true, drawingLegId: null, routeEditLegId: null });
  },

  stopPreview() {
    set({ playing: false, waitingToPlay: false, previewing: false, time: 0 });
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
