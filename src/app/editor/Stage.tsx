import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { canonicalViewport } from '../../core/defaults';
import { fitBounds, latitudeFromMercator, mercatorY, unwrapLongitude } from '../../core/geo';
import { buildTimeline, frameAt, overviewFrame, type FrameState, type Timeline } from '../../core/timeline';
import type { Film, FilmSettings, Leg, LngLat, Stop, Viewport } from '../../core/types';
import { getLanguage, useLanguage } from '../../i18n';
import { MapScene } from '../../map/scene';
import { photoDateRange, type DateRange } from '../../render/dateRange';
import { loadOverlayFonts } from '../../render/fonts';
import { drawOverlay, type OverlayContext } from '../../render/overlay';
import { reverseGeocode } from '../../services/geocode';
import { photoBitmap } from '../../storage/db';
import { editorSession, useEditor } from '../store';
import { Button } from '../ui';
import { DrawBar, DrawingLayer, useLegDrawing } from './drawing';
import { editorMessages } from './messages';
import { RouteEditing } from './routeEditing';
import { centerLongitude, containerPoint, pathNear } from './stageGeometry';
import { StopHandles } from './StopHandles';
import { Transport, type TransportHandle } from './Transport';

/** How often the playhead is published to the store while playing; the loop itself never renders React. */
const STORE_TIME_INTERVAL_MS = 100;
/** A stalled frame (tile decode, tab switch) advances the film by at most this much instead of skipping ahead. */
const MAX_FRAME_STEP_SECONDS = 0.25;
const MIN_PIXEL_RATIO = 0.5;
const MAX_PIXEL_RATIO = 3;
/** Caps the map's backing store on a huge stage: the most it had while laid out at 960 × 540 and drawn at up to 3×. */
const MAX_MAP_PIXELS = 2880 * 1620;
const PIXEL_RATIO_SETTLE_MS = 250;
/** Margin around a leg's two stops while it is drawn, as a share of the frame's short side. */
const DRAWING_MARGIN_SHARE = 0.2;
const DRAWING_MAX_ZOOM = 15;
/** Screen pixels at the bottom of the frame that the drawing hint covers; the leg is framed above them. */
const DRAWING_HINT_BAND = 48;
/** A tap this close to a leg's line, in screen pixels, opens that leg's route for editing instead of adding a stop. */
const LEG_TAP_PIXELS = 14;

interface Size {
  width: number;
  height: number;
}

interface Fit extends Size {
  scale: number;
}

interface StageFailure {
  kind: 'map' | 'frame';
  detail: string;
}

/** What the scene has been given so far, so each film change only pushes what actually changed. */
interface AppliedState {
  scene: MapScene | null;
  settings: FilmSettings | null;
  stops: Stop[] | null;
  legs: Leg[] | null;
  previewing: boolean | null;
  drawingIndex: number | null;
  routeEditLegId: string | null;
}

interface LiveState {
  film: Film | null;
  timeline: Timeline | null;
  viewport: Viewport;
  scene: MapScene | null;
  fit: Fit;
  drawingIndex: number;
  routeEditIndex: number;
  /** The canonical viewport stretched to the frame's shape: larger than the film's while route editing fills the stage. */
  frameViewport: Viewport;
  dateRange: DateRange | null;
}

/** The editing overview of one version of the route. Repaints that only refresh the overlay reuse it instead of walking every geometry again. */
interface OverviewCache {
  stops: Stop[];
  legs: Leg[];
  viewport: Viewport;
  frame: FrameState;
}

interface OverlaySurface {
  context: CanvasRenderingContext2D | null;
  args: OverlayContext | null;
  failed: boolean;
}

/** The film frame shown as large as the area allows, in whole CSS pixels so the map and its container agree exactly. */
function fitViewport(area: Size | null, viewport: Viewport): Fit {
  if (!area || area.width <= 0 || area.height <= 0) return { scale: 1, width: viewport.width, height: viewport.height };
  const scale = Math.min(area.width / viewport.width, area.height / viewport.height);
  return { scale, width: Math.max(1, Math.floor(viewport.width * scale)), height: Math.max(1, Math.floor(viewport.height * scale)) };
}

function pixelRatioFor(size: Size): number {
  const budget = Math.sqrt(MAX_MAP_PIXELS / (size.width * size.height));
  return Math.min(MAX_PIXEL_RATIO, Math.max(MIN_PIXEL_RATIO, Math.min(window.devicePixelRatio, budget)));
}

/** True when nothing that moves the overview camera changed (stop positions, routed geometries). */
function sameShape(stops: Stop[] | null, legs: Leg[] | null, nextStops: Stop[], nextLegs: Leg[]): boolean {
  if (!stops || !legs) return false;
  if (stops === nextStops && legs === nextLegs) return true;
  if (stops.length !== nextStops.length || legs.length !== nextLegs.length) return false;
  for (let index = 0; index < stops.length; index++) if (stops[index].lngLat !== nextStops[index].lngLat) return false;
  for (let index = 0; index < legs.length; index++) if (legs[index].geometry !== nextLegs[index].geometry) return false;
  return true;
}

/** The whole area at the scale the film frame would have in it: route editing shows more of the map around the same ground. */
function fillArea(area: Size, viewport: Viewport): Fit {
  return { scale: fitViewport(area, viewport).scale, width: Math.max(1, Math.floor(area.width)), height: Math.max(1, Math.floor(area.height)) };
}

/** The overview with its camera on part of the route: `points` in view with room to work around them, above a band of
 *  `hintBand` screen pixels at the bottom of the frame that a hint covers. */
function focusFrame(overview: FrameState, points: readonly LngLat[], viewport: Viewport, scale: number, hintBand: number): FrameState {
  const reference = points[0][0];
  let west = Infinity;
  let east = -Infinity;
  let south = Infinity;
  let north = -Infinity;
  for (const point of points) {
    const longitude = unwrapLongitude(point[0], reference);
    west = Math.min(west, longitude);
    east = Math.max(east, longitude);
    south = Math.min(south, point[1]);
    north = Math.max(north, point[1]);
  }
  // The hint is laid out in screen pixels, so the smaller the stage is shown, the more of the map it covers.
  const band = Math.min(hintBand / scale, viewport.height / 3);
  const fitted = fitBounds(
    [
      [west, south],
      [east, north],
    ],
    { width: viewport.width, height: viewport.height - band },
    Math.min(viewport.width, viewport.height) * DRAWING_MARGIN_SHARE,
  );
  const zoom = Math.min(fitted.zoom, DRAWING_MAX_ZOOM);
  const centerY = mercatorY(fitted.center[1]) + band / 2 / (512 * 2 ** zoom);
  return { ...overview, camera: { center: [fitted.center[0], latitudeFromMercator(centerY)], zoom, bearing: 0, pitch: 0 } };
}

/** Where the camera goes while a leg's route is edited: the route, or its stops and via points while it is being found. */
function routeFocus(film: Film, legIndex: number): readonly LngLat[] {
  const leg = film.legs[legIndex];
  if (leg.status !== 'pending' && leg.geometry.length >= 2) return leg.geometry;
  return [film.stops[legIndex].lngLat, ...(leg.via ?? []), film.stops[legIndex + 1].lngLat];
}

export function Stage() {
  const language = useLanguage();
  const t = editorMessages[language];
  const film = useEditor((state) => state.film);
  const previewing = useEditor((state) => state.previewing);
  const playing = useEditor((state) => state.playing);
  const drawingLegId = useEditor((state) => state.drawingLegId);
  const routeEditLegId = useEditor((state) => state.routeEditLegId);
  const filmId = film?.id;
  const aspect = film?.settings.aspect ?? '16:9';
  const viewport = useMemo(() => canonicalViewport(aspect), [aspect]);
  const drawingIndex = film && drawingLegId ? film.legs.findIndex((leg) => leg.id === drawingLegId) : -1;
  const routeEditIndex = film && routeEditLegId && !previewing ? film.legs.findIndex((leg) => leg.id === routeEditLegId) : -1;
  const editingRoute = routeEditIndex >= 0;

  const [area, setArea] = useState<Size | null>(null);
  const [scene, setScene] = useState<MapScene | null>(null);
  const [failure, setFailure] = useState<StageFailure | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [locating, setLocating] = useState(0);
  const fit = useMemo(() => (editingRoute && area ? fillArea(area, viewport) : fitViewport(area, viewport)), [area, viewport, editingRoute]);
  const frameViewport = useMemo(() => ({ width: fit.width / fit.scale, height: fit.height / fit.scale }), [fit]);
  const measured = area !== null;
  /** The map is laid out at the frame's real size, so the stage tools measure positions in frame pixels. */
  const mapSize = useMemo(() => ({ width: fit.width, height: fit.height }), [fit.width, fit.height]);
  const drawing = useLegDrawing(scene, film, drawingIndex, mapSize);

  /** What the map draws for each leg. While a leg is drawn, its old route would lie under the new line, and while an
   *  edited route is found the route layer shows where it will go: the map gets either leg folded onto its first stop.
   *  Any other leg waiting for its route stands in as straight lines through its via points. */
  const sceneLegs = useMemo(() => {
    if (!film) return null;
    let legs: Leg[] | null = null;
    for (let index = 0; index < film.legs.length; index++) {
      const leg = film.legs[index];
      const from = film.stops[index].lngLat;
      if (index === drawingIndex || (index === routeEditIndex && leg.status === 'pending')) {
        (legs ??= film.legs.slice())[index] = { ...leg, geometry: [from, from] };
      } else if (leg.status === 'pending' && leg.via) {
        (legs ??= film.legs.slice())[index] = { ...leg, geometry: [from, ...leg.via, film.stops[index + 1].lngLat] };
      }
    }
    return legs ?? film.legs;
  }, [film?.stops, film?.legs, drawingIndex, routeEditIndex]);

  const timeline = useMemo(() => {
    if (!film) return null;
    try {
      return buildTimeline(film, viewport);
    } catch (error) {
      console.error('Could not build the timeline', error);
      return null;
    }
  }, [film?.stops, film?.legs, film?.settings, viewport]);
  /** A film without stops has title cards at most; there is nothing to play or scrub yet. */
  const playable = film && film.stops.length > 0 ? timeline : null;

  /** Capture dates of the film's photos, which the postcard title card prints; the export derives the same range. */
  const photos = useEditor((state) => state.photos);
  const dateRange = useMemo(() => photoDateRange(film?.stops ?? [], (photoId) => photos[photoId]?.takenAt), [film?.stops, photos]);

  const areaRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const transportRef = useRef<TransportHandle>(null);

  const playhead = useRef(0);
  /** Last time this component wrote to the store, to tell its own writes from external seeks. */
  const publishedTime = useRef(0);
  const frameFailed = useRef(false);
  const repaintRequest = useRef(0);
  const appliedRatio = useRef(0);
  const clickQueue = useRef<Promise<void>>(Promise.resolve());
  const bitmaps = useRef(new Map<string, ImageBitmap>());
  const overlay = useRef<OverlaySurface>({ context: null, args: null, failed: false });
  const applied = useRef<AppliedState>({ scene: null, settings: null, stops: null, legs: null, previewing: null, drawingIndex: null, routeEditLegId: null });
  const overview = useRef<OverviewCache | null>(null);
  /** Set when a stop was dragged on the map: the user chose this view, so the route changes that follow must not re-frame it. */
  const holdCamera = useRef(false);
  /** Set when a tap on the map opened a leg for route editing: the camera stays on what the user was looking at. */
  const keepCameraForRouteEdit = useRef(false);
  /** The leg opened for route editing stays framed while the stage grows around it, until the user takes the map. */
  const reframeRouteLeg = useRef(false);

  // Latest render's values for the animation loop and subscriptions, which must not re-subscribe per edit.
  const live = useRef<LiveState>({ film, timeline, viewport, scene, fit, drawingIndex, routeEditIndex, frameViewport, dateRange }).current;
  live.film = film;
  live.timeline = timeline;
  live.viewport = viewport;
  live.scene = scene;
  live.fit = fit;
  live.drawingIndex = drawingIndex;
  live.routeEditIndex = routeEditIndex;
  live.frameViewport = frameViewport;
  live.dateRange = dateRange;

  const reportFailure = useCallback((kind: StageFailure['kind'], error: unknown) => {
    console.error(kind === 'map' ? 'Map scene failed' : 'Preview frame failed', error);
    setFailure((current) => current ?? { kind, detail: error instanceof Error ? error.message : String(error) });
    if (useEditor.getState().playing) useEditor.setState({ playing: false });
  }, []);

  const paintOverlay = useCallback(
    (frame: FrameState) => {
      const canvas = canvasRef.current;
      const surface = overlay.current;
      if (!canvas || !live.film || !live.timeline || surface.failed) return;
      const context = (surface.context ??= canvas.getContext('2d'));
      if (!context) return;
      const args = (surface.args ??= { film: live.film, timeline: live.timeline, frame, width: 0, height: 0, scale: 1, photos: bitmaps.current });
      args.film = live.film;
      args.timeline = live.timeline;
      args.frame = frame;
      args.width = canvas.width;
      args.height = canvas.height;
      args.scale = canvas.width / live.viewport.width;
      args.dateRange = live.dateRange;
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.clearRect(0, 0, canvas.width, canvas.height);
      context.save();
      try {
        drawOverlay(context, args);
      } catch (error) {
        surface.failed = true;
        console.error('Overlay drawing failed', error);
      }
      context.restore();
    },
    [live],
  );

  /** Draws the frame for the current mode. `moveCamera` only matters while editing, where the user owns the camera between route changes. */
  const renderFrame = useCallback(
    (moveCamera: boolean): boolean => {
      const { film: currentFilm, timeline: currentTimeline, scene: currentScene } = live;
      if (!currentFilm) return false;
      try {
        let frame: FrameState;
        if (useEditor.getState().previewing && currentTimeline) {
          if (playhead.current > currentTimeline.duration) playhead.current = currentTimeline.duration;
          frame = frameAt(currentFilm, currentTimeline, live.viewport, playhead.current);
          currentScene?.applyFrame(frame);
        } else {
          let cached = overview.current;
          if (!cached || cached.stops !== currentFilm.stops || cached.legs !== currentFilm.legs || cached.viewport !== live.viewport) {
            cached = { stops: currentFilm.stops, legs: currentFilm.legs, viewport: live.viewport, frame: overviewFrame(currentFilm, live.viewport) };
            overview.current = cached;
          }
          frame = cached.frame;
          if (moveCamera) {
            let camera = frame;
            if (live.drawingIndex >= 0) {
              const points = [currentFilm.stops[live.drawingIndex].lngLat, currentFilm.stops[live.drawingIndex + 1].lngLat];
              camera = focusFrame(frame, points, live.viewport, live.fit.scale, DRAWING_HINT_BAND);
            } else if (live.routeEditIndex >= 0) {
              camera = focusFrame(frame, routeFocus(currentFilm, live.routeEditIndex), live.frameViewport, live.fit.scale, 0);
            }
            currentScene?.applyFrame(camera);
          }
        }
        paintOverlay(frame);
      } catch (error) {
        if (!frameFailed.current) {
          frameFailed.current = true;
          reportFailure('frame', error);
        }
        return false;
      }
      if (frameFailed.current) {
        frameFailed.current = false;
        setFailure((current) => (current?.kind === 'frame' ? null : current));
      }
      return true;
    },
    [live, paintOverlay, reportFailure],
  );

  const publishTime = useCallback((time: number) => {
    publishedTime.current = time;
    useEditor.setState({ time });
  }, []);

  const selectStop = useCallback((index: number) => {
    const state = useEditor.getState();
    if (state.drawingLegId) return;
    state.select({ kind: 'stop', index });
    state.setTab('route');
  }, []);

  const moveStop = useCallback((index: number, lngLat: LngLat) => {
    holdCamera.current = true;
    useEditor.getState().updateStop(index, { lngLat });
  }, []);

  const addPlaceAt = useCallback((lngLat: [number, number]) => {
    const state = useEditor.getState();
    const session = editorSession();
    if (!state.film || state.previewing || state.drawingLegId) return;
    setLocating((count) => count + 1);
    // Chained so stops land in click order even when the lookups resolve out of order.
    clickQueue.current = clickQueue.current
      .then(async () => {
        const found = await reverseGeocode(lngLat, { lang: getLanguage() }).catch(() => null);
        const current = useEditor.getState();
        if (editorSession() !== session) return;
        const coordinates = `${lngLat[1].toFixed(3)}, ${lngLat[0].toFixed(3)}`;
        // The stop sits where the user clicked, not at the centre of whatever the geocoder matched.
        current.addPlace(found ? { ...found, lngLat } : { name: coordinates, label: coordinates, lngLat });
      })
      .finally(() => setLocating((count) => count - 1));
  }, []);

  /** A tap on a leg's line opens its route for editing; anywhere else it ends route editing, or else adds a stop. */
  const handleMapClick = useCallback(
    (lngLat: LngLat) => {
      const state = useEditor.getState();
      const currentScene = live.scene;
      if (!state.film || state.previewing || state.drawingLegId || !currentScene) return;
      const center = centerLongitude(currentScene, live.fit.width, live.fit.height);
      const [x, y] = containerPoint(currentScene, lngLat, center);
      const legIndex = pathNear(currentScene, state.film.legs.map((leg) => leg.geometry), x, y, LEG_TAP_PIXELS, center);
      if (legIndex >= 0) {
        if (state.film.legs[legIndex].id !== state.routeEditLegId) keepCameraForRouteEdit.current = true;
        state.startRouteEditing(legIndex);
      } else if (state.routeEditLegId) {
        state.stopRouteEditing();
      } else {
        addPlaceAt(lngLat);
      }
    },
    [live, addPlaceAt],
  );

  useLayoutEffect(() => {
    const element = areaRef.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setArea((current) => (current && current.width === width && current.height === height ? current : { width, height }));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.width = Math.max(1, Math.round(fit.width * window.devicePixelRatio));
    canvas.height = Math.max(1, Math.round(fit.height * window.devicePixelRatio));
    // Resized in place: rotating a phone or dragging the sheet must not rebuild the map.
    live.scene?.fitContainer(fit.scale);
    renderFrame(live.routeEditIndex >= 0 && reframeRouteLeg.current);
  }, [fit.width, fit.height, fit.scale, live, renderFrame]);

  // One scene per editor session; only an aspect change (a different canonical viewport) rebuilds it.
  useEffect(() => {
    const container = mapRef.current;
    const initial = useEditor.getState();
    if (!container || !measured || !initial.film) return;
    // Each scene gets its own host element, so tearing an old map down can never strip the container a newer one is using.
    const host = document.createElement('div');
    host.className = 'stage__map-host';
    container.append(host);
    let disposed = false;
    let teardown = () => host.remove();
    const settings = initial.film.settings;
    const pixelRatio = pixelRatioFor(live.fit);

    MapScene.create({ container: host, settings, interactive: !initial.previewing, pixelRatio, photos: photoBitmap })
      .then((created) => {
        teardown = () => {
          try {
            created.destroy();
          } catch (error) {
            console.error('Map scene teardown failed', error);
          }
          host.remove();
        };
        if (disposed) {
          teardown();
          return;
        }
        created.fitContainer(live.fit.scale);
        const stopListening = [created.onMapClick(handleMapClick), created.onStopClick(selectStop)];
        const destroy = teardown;
        teardown = () => {
          for (const stop of stopListening) stop();
          destroy();
        };
        appliedRatio.current = pixelRatio;
        applied.current = { scene: created, settings, stops: null, legs: null, previewing: null, drawingIndex: null, routeEditLegId: null };
        setFailure((current) => (current?.kind === 'map' ? null : current));
        setScene(created);
      })
      .catch((error: unknown) => {
        if (!disposed) reportFailure('map', error);
      });

    return () => {
      disposed = true;
      // Cleared before this commit's other effects run, so none of them touches the scene being destroyed.
      applied.current.scene = null;
      live.scene = null;
      setScene(null);
      teardown();
    };
  }, [filmId, aspect, attempt, measured, live, handleMapClick, selectStop, reportFailure]);

  // Film -> scene. Runs per edit, never per animation frame.
  useEffect(() => {
    if (!film || !sceneLegs) return;
    const last = applied.current;
    if (!scene || last.scene !== scene) {
      renderFrame(false);
      transportRef.current?.setTime(playhead.current);
      return;
    }
    // Route editing ends where it began, the way drawing does; opening it frames the leg unless a tap on its line did.
    const routeEditChanged = last.routeEditLegId !== routeEditLegId;
    const modeChanged = last.previewing !== previewing || last.drawingIndex !== drawingIndex || (routeEditChanged && !editingRoute);
    const frameRouteLeg = routeEditChanged && editingRoute && !keepCameraForRouteEdit.current;
    if (routeEditChanged) {
      keepCameraForRouteEdit.current = false;
      reframeRouteLeg.current = frameRouteLeg;
    }
    const shapeChanged = !sameShape(last.stops, last.legs, film.stops, sceneLegs);
    if (modeChanged || last.stops?.length !== film.stops.length) holdCamera.current = false;
    try {
      if (last.previewing !== previewing) scene.setInteractive(!previewing);
      if (last.settings !== film.settings) {
        scene.setSettings(film.settings).then(
          () => {
            if (applied.current.scene === scene) renderFrame(false);
          },
          (error: unknown) => reportFailure('map', error),
        );
      }
      if (last.stops !== film.stops || last.legs !== sceneLegs) scene.setFilm(sceneLegs === film.legs ? film : { ...film, legs: sceneLegs });
    } catch (error) {
      reportFailure('map', error);
      return;
    }
    last.settings = film.settings;
    last.stops = film.stops;
    last.legs = sceneLegs;
    last.previewing = previewing;
    last.drawingIndex = drawingIndex;
    last.routeEditLegId = routeEditLegId;
    // While a leg is drawn or its route edited, or after a stop was dragged, the camera is where the user put it; a route
    // arriving must not take it away.
    renderFrame(modeChanged || frameRouteLeg || (shapeChanged && drawingIndex < 0 && !editingRoute && !holdCamera.current));
    transportRef.current?.setTime(playhead.current);
  }, [scene, film, sceneLegs, previewing, drawingIndex, routeEditLegId, editingRoute, renderFrame, reportFailure]);

  useEffect(() => {
    overlay.current.failed = false;
  }, [timeline]);

  const overlayFont = film?.settings.font;
  const overlayTitle = film?.settings.title;
  const overlaySubtitle = film?.settings.subtitle;
  const overlayStops = film?.stops;
  useEffect(() => {
    const current = useEditor.getState().film;
    if (!current) return;
    let cancelled = false;
    void loadOverlayFonts(current).then(() => {
      if (!cancelled) renderFrame(false);
    });
    return () => {
      cancelled = true;
    };
  }, [overlayFont, overlayTitle, overlaySubtitle, overlayStops, renderFrame]);

  // Photo records arrive after the film opens; a title card already on screen has to pick their dates up.
  // The range is a fresh object per stop edit, so only its two dates decide whether anything needs repainting.
  // The overlay's own words (dates, distance label) follow the interface language, so a switch repaints too.
  const dateFrom = dateRange?.from;
  const dateTo = dateRange?.to;
  useEffect(() => {
    renderFrame(false);
  }, [dateFrom, dateTo, language, renderFrame]);

  useEffect(() => {
    if (!scene) return;
    const timer = window.setTimeout(() => {
      const pixelRatio = pixelRatioFor(mapSize);
      if (Math.abs(pixelRatio - appliedRatio.current) < 0.05) return;
      appliedRatio.current = pixelRatio;
      try {
        // `MapScene.map` is deliberately untyped; MapLibre's setPixelRatio is the only thing needed from it.
        const map = scene.map;
        if (map && typeof map === 'object' && 'setPixelRatio' in map && typeof map.setPixelRatio === 'function') map.setPixelRatio(pixelRatio);
      } catch (error) {
        console.warn('Could not update the map pixel ratio', error);
      }
    }, PIXEL_RATIO_SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [scene, mapSize]);

  // Photo thumbnails and the logo are decoded ahead of drawing because the overlay must never await.
  const logoId = film?.settings.logoId ?? null;
  const photoIds = useMemo(() => {
    const ids: string[] = [];
    for (const stop of film?.stops ?? []) for (const photoId of stop.photoIds) ids.push(photoId);
    if (logoId) ids.push(logoId);
    return ids.join(' ');
  }, [film?.stops, logoId]);

  useEffect(() => {
    let current = true;
    const wanted = photoIds ? photoIds.split(' ') : [];
    const cache = bitmaps.current;
    for (const photoId of cache.keys()) if (!wanted.includes(photoId)) cache.delete(photoId);
    for (const photoId of wanted) {
      if (cache.has(photoId)) continue;
      photoBitmap(photoId).then(
        (bitmap) => {
          if (!current || !bitmap) return;
          cache.set(photoId, bitmap);
          if (repaintRequest.current) return;
          repaintRequest.current = requestAnimationFrame(() => {
            repaintRequest.current = 0;
            renderFrame(false);
          });
        },
        (error: unknown) => console.warn('Could not decode a photo thumbnail', error),
      );
    }
    return () => {
      current = false;
      cancelAnimationFrame(repaintRequest.current);
      repaintRequest.current = 0;
    };
  }, [photoIds, renderFrame]);

  // Seeks from outside the loop (scrubber, panels, stopPreview).
  useEffect(
    () =>
      useEditor.subscribe((state, previous) => {
        if (state.time === previous.time || state.time === publishedTime.current) return;
        publishedTime.current = state.time;
        playhead.current = state.time;
        transportRef.current?.setTime(state.time);
        renderFrame(true);
      }),
    [renderFrame],
  );

  // Playback: writes straight to the map, the overlay canvas and the transport; React is not involved per frame.
  useEffect(() => {
    if (!playing) return;
    const duration = playable?.duration ?? 0;
    if (duration <= 0) {
      useEditor.getState().stopPreview();
      return;
    }
    if (playhead.current >= duration - 1e-3) playhead.current = 0;
    let previousTick = performance.now();
    let lastPublish = previousTick;
    let frameRequest = requestAnimationFrame(function tick(now: number) {
      const step = Math.min((now - previousTick) / 1000, MAX_FRAME_STEP_SECONDS);
      previousTick = now;
      const time = Math.min(playhead.current + step, duration);
      playhead.current = time;
      const drawn = renderFrame(true);
      transportRef.current?.setTime(time);
      if (!drawn || time >= duration) {
        useEditor.setState({ playing: false });
        return;
      }
      if (now - lastPublish >= STORE_TIME_INTERVAL_MS) {
        lastPublish = now;
        publishTime(time);
      }
      frameRequest = requestAnimationFrame(tick);
    });
    return () => {
      cancelAnimationFrame(frameRequest);
      publishTime(playhead.current);
    };
  }, [playing, playable, renderFrame, publishTime]);

  const togglePlay = useCallback(() => {
    const state = useEditor.getState();
    state.setPlaying(!state.playing);
  }, []);

  const seek = useCallback((time: number) => {
    const state = useEditor.getState();
    if (state.playing) state.setPlaying(false);
    state.seek(time);
  }, []);

  if (!film) return null;

  const frameStyle = { width: fit.width, height: fit.height, '--stage-scale': fit.scale, visibility: measured ? undefined : 'hidden' } as CSSProperties;
  const drawnFrom = drawing ? film.stops[drawingIndex] : undefined;
  const drawnTo = drawing ? film.stops[drawingIndex + 1] : undefined;
  const routeEditLeg = editingRoute ? film.legs[routeEditIndex] : undefined;

  return (
    <section className="stage" aria-label={t.preview} style={{ '--film-aspect': `${viewport.width} / ${viewport.height}` } as CSSProperties}>
      <div
        className="stage__area"
        ref={areaRef}
        onPointerDownCapture={() => {
          reframeRouteLeg.current = false;
        }}
      >
        <div
          className="stage__frame"
          style={frameStyle}
          data-mode={previewing ? 'preview' : drawing ? 'draw' : routeEditLeg ? 'route' : 'edit'}
          data-tilt-shift={film.settings.tiltShift || undefined}
        >
          <div className="stage__map" ref={mapRef} style={{ width: fit.width, height: fit.height }} />
          {film.settings.tiltShift ? (
            <>
              <div className="stage__tilt stage__tilt--top" />
              <div className="stage__tilt stage__tilt--bottom" />
            </>
          ) : null}
          <canvas className="stage__overlay" ref={canvasRef} />
          {!scene || previewing ? null : drawing && drawnFrom && drawnTo ? (
            <DrawingLayer scene={scene} viewport={mapSize} scale={1} from={drawnFrom.lngLat} to={drawnTo.lngLat} color={film.settings.lineColor} drawing={drawing} />
          ) : (
            <>
              {routeEditLeg ? (
                <RouteEditing
                  key={routeEditLeg.id}
                  scene={scene}
                  viewport={mapSize}
                  legIndex={routeEditIndex}
                  leg={routeEditLeg}
                  from={film.stops[routeEditIndex].lngLat}
                  to={film.stops[routeEditIndex + 1].lngLat}
                  color={film.settings.lineColor}
                />
              ) : null}
              <StopHandles scene={scene} viewport={mapSize} scale={1} stops={film.stops} onSelect={selectStop} onMove={moveStop} />
            </>
          )}
          {failure ? (
            <div className="stage__error" role="alert">
              <strong>{failure.kind === 'map' ? t.mapFailed : t.previewFailed}</strong>
              <span>{failure.detail}</span>
              {failure.kind === 'map' ? (
                <Button
                  size="sm"
                  onClick={() => {
                    setFailure(null);
                    setAttempt((count) => count + 1);
                  }}
                >
                  {t.tryAgain}
                </Button>
              ) : null}
            </div>
          ) : null}
          {locating > 0 ? (
            <p className="stage__hint" role="status">
              {t.findingPlaceName}
            </p>
          ) : drawing ? (
            <p className="stage__hint" role="status">
              {drawing.panning ? t.drawHintPanning : drawing.points.length === 0 ? t.drawHintStart : t.drawHintFinish}
            </p>
          ) : scene && !previewing && film.stops.length === 0 ? (
            <p className="stage__hint">{t.firstStopHint}</p>
          ) : null}
        </div>
      </div>
      {drawing && drawnFrom && drawnTo ? (
        <DrawBar drawing={drawing} fromName={drawnFrom.name} toName={drawnTo.name} />
      ) : (
        <Transport ref={transportRef} timeline={playable} playing={playing} previewing={previewing} onToggle={togglePlay} onSeek={seek} onStop={useEditor.getState().stopPreview} />
      )}
    </section>
  );
}
