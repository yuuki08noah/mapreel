import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { canonicalViewport } from '../../core/defaults';
import { buildTimeline, frameAt, overviewFrame, type FrameState, type Timeline } from '../../core/timeline';
import type { Film, FilmSettings, Leg, Stop, Viewport } from '../../core/types';
import { MapScene } from '../../map/scene';
import { loadOverlayFonts } from '../../render/fonts';
import { drawOverlay, type OverlayContext } from '../../render/overlay';
import { reverseGeocode } from '../../services/geocode';
import { photoBitmap } from '../../storage/db';
import { useEditor } from '../store';
import { Button } from '../ui';
import { Transport, type TransportHandle } from './Transport';

/** How often the playhead is published to the store while playing; the loop itself never renders React. */
const STORE_TIME_INTERVAL_MS = 100;
/** A stalled frame (tile decode, tab switch) advances the film by at most this much instead of skipping ahead. */
const MAX_FRAME_STEP_SECONDS = 0.25;
const MIN_PIXEL_RATIO = 0.5;
const MAX_PIXEL_RATIO = 3;
const PIXEL_RATIO_SETTLE_MS = 250;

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
}

interface LiveState {
  film: Film | null;
  timeline: Timeline | null;
  viewport: Viewport;
  scene: MapScene | null;
  scale: number;
}

interface OverlaySurface {
  context: CanvasRenderingContext2D | null;
  args: OverlayContext | null;
  failed: boolean;
}

function fitViewport(area: Size | null, viewport: Viewport): Fit {
  if (!area || area.width <= 0 || area.height <= 0) return { scale: 1, width: viewport.width, height: viewport.height };
  const scale = Math.min(area.width / viewport.width, area.height / viewport.height);
  return { scale, width: viewport.width * scale, height: viewport.height * scale };
}

/** The map is laid out at the canonical viewport and CSS-scaled, so its backing store follows the on-screen size, not the layout size. */
function pixelRatioFor(scale: number): number {
  return Math.min(MAX_PIXEL_RATIO, Math.max(MIN_PIXEL_RATIO, window.devicePixelRatio * scale));
}

/** True when nothing that moves the overview camera changed (stop positions, routed geometries). */
function sameShape(stops: Stop[] | null, legs: Leg[] | null, film: Film): boolean {
  if (!stops || !legs) return false;
  if (stops === film.stops && legs === film.legs) return true;
  if (stops.length !== film.stops.length || legs.length !== film.legs.length) return false;
  for (let index = 0; index < stops.length; index++) if (stops[index].lngLat !== film.stops[index].lngLat) return false;
  for (let index = 0; index < legs.length; index++) if (legs[index].geometry !== film.legs[index].geometry) return false;
  return true;
}

export function Stage() {
  const film = useEditor((state) => state.film);
  const previewing = useEditor((state) => state.previewing);
  const playing = useEditor((state) => state.playing);
  const filmId = film?.id;
  const aspect = film?.settings.aspect ?? '16:9';
  const viewport = useMemo(() => canonicalViewport(aspect), [aspect]);

  const [area, setArea] = useState<Size | null>(null);
  const [scene, setScene] = useState<MapScene | null>(null);
  const [failure, setFailure] = useState<StageFailure | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [locating, setLocating] = useState(0);
  const fit = useMemo(() => fitViewport(area, viewport), [area, viewport]);
  const measured = area !== null;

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
  const applied = useRef<AppliedState>({ scene: null, settings: null, stops: null, legs: null, previewing: null });

  // Latest render's values for the animation loop and subscriptions, which must not re-subscribe per edit.
  const live = useRef<LiveState>({ film, timeline, viewport, scene, scale: fit.scale }).current;
  live.film = film;
  live.timeline = timeline;
  live.viewport = viewport;
  live.scene = scene;
  live.scale = fit.scale;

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
          frame = overviewFrame(currentFilm, live.viewport);
          if (moveCamera) currentScene?.applyFrame(frame);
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

  const addPlaceAt = useCallback((lngLat: [number, number]) => {
    const state = useEditor.getState();
    const targetFilmId = state.film?.id;
    if (!targetFilmId || state.previewing) return;
    setLocating((count) => count + 1);
    // Chained so stops land in click order even when the lookups resolve out of order.
    clickQueue.current = clickQueue.current
      .then(async () => {
        const found = await reverseGeocode(lngLat, { lang: 'ko' }).catch(() => null);
        const current = useEditor.getState();
        if (current.film?.id !== targetFilmId) return;
        const coordinates = `${lngLat[1].toFixed(3)}, ${lngLat[0].toFixed(3)}`;
        // The stop sits where the user clicked, not at the centre of whatever the geocoder matched.
        current.addPlace(found ? { ...found, lngLat } : { name: coordinates, label: coordinates, lngLat });
      })
      .finally(() => setLocating((count) => count - 1));
  }, []);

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
    renderFrame(false);
  }, [fit.width, fit.height, renderFrame]);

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
    const pixelRatio = pixelRatioFor(live.scale);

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
        const stopListening = [
          created.onMapClick(addPlaceAt),
          created.onStopClick((index) => {
            const state = useEditor.getState();
            state.select({ kind: 'stop', index });
            state.setTab('route');
          }),
        ];
        const destroy = teardown;
        teardown = () => {
          for (const stop of stopListening) stop();
          destroy();
        };
        appliedRatio.current = pixelRatio;
        applied.current = { scene: created, settings, stops: null, legs: null, previewing: null };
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
  }, [filmId, aspect, attempt, measured, live, addPlaceAt, reportFailure]);

  // Film -> scene. Runs per edit, never per animation frame.
  useEffect(() => {
    if (!film) return;
    const last = applied.current;
    if (!scene || last.scene !== scene) {
      renderFrame(false);
      transportRef.current?.setTime(playhead.current);
      return;
    }
    const modeChanged = last.previewing !== previewing;
    const shapeChanged = !sameShape(last.stops, last.legs, film);
    try {
      if (modeChanged) scene.setInteractive(!previewing);
      if (last.settings !== film.settings) {
        scene.setSettings(film.settings).then(
          () => {
            if (applied.current.scene === scene) renderFrame(false);
          },
          (error: unknown) => reportFailure('map', error),
        );
      }
      if (last.stops !== film.stops || last.legs !== film.legs) scene.setFilm(film);
    } catch (error) {
      reportFailure('map', error);
      return;
    }
    last.settings = film.settings;
    last.stops = film.stops;
    last.legs = film.legs;
    last.previewing = previewing;
    renderFrame(modeChanged || shapeChanged);
    transportRef.current?.setTime(playhead.current);
  }, [scene, film, previewing, renderFrame, reportFailure]);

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

  useEffect(() => {
    if (!scene) return;
    const timer = window.setTimeout(() => {
      const pixelRatio = pixelRatioFor(fit.scale);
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
  }, [scene, fit.scale]);

  // Photo thumbnails are decoded ahead of drawing because the overlay must never await.
  const photoIds = useMemo(() => {
    const ids: string[] = [];
    for (const stop of film?.stops ?? []) for (const photoId of stop.photoIds) ids.push(photoId);
    return ids.join(' ');
  }, [film?.stops]);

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

  return (
    <section className="stage" aria-label="미리보기" style={{ '--film-aspect': `${viewport.width} / ${viewport.height}` } as CSSProperties}>
      <div className="stage__area" ref={areaRef}>
        <div className="stage__frame" style={frameStyle} data-mode={previewing ? 'preview' : 'edit'} data-tilt-shift={film.settings.tiltShift || undefined}>
          <div className="stage__map" ref={mapRef} style={{ width: viewport.width, height: viewport.height, transform: `scale(${fit.scale})` }} />
          {film.settings.tiltShift ? (
            <>
              <div className="stage__tilt stage__tilt--top" />
              <div className="stage__tilt stage__tilt--bottom" />
            </>
          ) : null}
          <canvas className="stage__overlay" ref={canvasRef} />
          {failure ? (
            <div className="stage__error" role="alert">
              <strong>{failure.kind === 'map' ? '지도를 불러오지 못했어요' : '미리보기를 그리지 못했어요'}</strong>
              <span>{failure.detail}</span>
              {failure.kind === 'map' ? (
                <Button
                  size="sm"
                  onClick={() => {
                    setFailure(null);
                    setAttempt((count) => count + 1);
                  }}
                >
                  다시 시도
                </Button>
              ) : null}
            </div>
          ) : null}
          {locating > 0 ? (
            <p className="stage__hint" role="status">
              장소 이름을 찾는 중이에요
            </p>
          ) : scene && !previewing && film.stops.length === 0 ? (
            <p className="stage__hint">지도를 누르면 그 자리가 첫 장소가 돼요</p>
          ) : null}
        </div>
      </div>
      <Transport ref={transportRef} timeline={playable} playing={playing} previewing={previewing} onToggle={togglePlay} onSeek={seek} onStop={useEditor.getState().stopPreview} />
    </section>
  );
}
