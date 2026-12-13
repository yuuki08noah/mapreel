// OWNER: map agent. Wraps MapLibre; renders route, stops, vehicle, labels, country fill.
import type { Feature, FeatureCollection, LineString, Point } from 'geojson';
import {
  MapLibreMap,
  setWorkerUrl,
  type ErrorEvent,
  type GeoJSONSource,
  type GeoJSONSourceDiff,
  type MapMouseEvent,
  type MapSourceDataEvent,
} from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import type { Film, FilmSettings, Leg, LngLat, MapStyleId, PhotoResolver, Stop } from '../core/types';
import type { FrameState } from '../core/timeline';
import type { Language } from '../i18n';
import type { RasterImage } from './canvas';
import type * as classicDetail from './classicDetail';
import { loadCountryAtlas, type CountryAtlas } from './countries';
import { flagImageId, renderFlagMarker } from './flagMarker';
import {
  EMPTY_COLLECTION,
  LAYER,
  LIVE_SOURCE,
  OVERLAP_PART,
  PHOTOS_SOURCE,
  ROUTE_SOURCE,
  TRAIL_SOURCE,
  STATE_ACTIVE_STOP,
  STATE_REACHED_STOPS,
  STOPS_SOURCE,
  STOP_HIT_LAYERS,
  VEHICLE_SOURCE,
  TERRAIN_SPEC,
  applyCountryFill,
  applyLabelVisibility,
  applyLineSettings,
  applyPointColor,
  applyReliefVisibility,
  composeStyle,
  countryFillVisible,
} from './layers';
import { applyLabelLanguage } from './labelLanguage';
import { getLanguage, subscribeLanguage } from '../i18n';
import { LiveOverlay } from './liveLayer';
import { copyMark, planTipPatch, type LiveMark } from './liveTip';
import { parsePhotoImageId, photoImageId, renderPhotoMarker } from './photoMarker';
import { PartialPath, buildLegPath, chunkSizeFor, vertexIndexAt, type LegPath } from './routeGeometry';
import { SpaceBackdrop } from './spaceBackdrop';
import { settledWithinLimits, styleLoaded, type StartupLimits } from './startup';
import { CLASSIC_DETAIL_MIN_ZOOM, CLASSIC_DETAIL_SOURCE, COUNTRIES_SOURCE, LOCAL_IDEOGRAPH_FONT_FAMILY, loadBaseStyle, type BaseStyle } from './styles';
import { MAX_ALTITUDE_SCALE, parseVehicleImageId, renderVehicleIcon, vehicleImageId, type DrawableVehicle } from './vehicleIcons';

export { attributionFor } from './attribution';

// MapLibre 6 looks for its worker next to its own module, which no bundler output provides.
setWorkerUrl(workerUrl);

export interface MapStyleInfo {
  id: MapStyleId;
  /** Picker name in each UI language. */
  label: Record<Language, string>;
  /** True when the overview needs network tiles; atlas basemaps load only close-up detail remotely. */
  remote: boolean;
  /** Small preview swatch color for the picker. */
  swatch: string;
}

export const MAP_STYLES: MapStyleInfo[] = [
  { id: 'dark', label: { en: 'Dark', ko: '어두운 지도' }, remote: false, swatch: '#0c1722' },
  { id: 'light', label: { en: 'Light', ko: '밝은 지도' }, remote: false, swatch: '#dce6eb' },
  { id: 'classic', label: { en: 'Classic', ko: '클래식' }, remote: false, swatch: '#9fd0ee' },
  { id: 'liberty', label: { en: 'Detailed', ko: '상세 지도' }, remote: true, swatch: '#f3dfa8' },
  { id: 'satellite', label: { en: 'Satellite', ko: '위성' }, remote: true, swatch: '#2f5d46' },
  { id: 'outdoor', label: { en: 'Outdoor', ko: '아웃도어' }, remote: true, swatch: '#b9d8a0' },
];

export interface SceneOptions {
  container: HTMLElement;
  settings: FilmSettings;
  /** Editing mode: user can pan/zoom/click. Export/preview playback sets false. */
  interactive: boolean;
  /** Override devicePixelRatio (export uses it to hit an exact output size). */
  pixelRatio?: number;
  /** Required for export so the canvas can be read after render. */
  preserveDrawingBuffer?: boolean;
  photos?: PhotoResolver;
  /** Cancels startup: `create` rejects with the signal's reason and removes the map it had begun. */
  signal?: AbortSignal;
}

const DONE = { done: true };
const NOT_DONE = { done: false };
const VISITED = { visited: true };
const NOT_VISITED = { visited: false };
/** Progress at which a leg counts as fully drawn and is shown from the static route source. */
const LEG_DONE_THRESHOLD = 1 - 1e-9;
const CLICK_SLOP = 6;
const MAX_FOLLOW_UP_REDRAWS = 8;
/** A style that has not loaded by then never will: MapLibre reports nothing more for a style it gave up on. */
const STARTUP_TIMEOUT_MS = 20000;
/** Wait before the classic style's close-up tiles are tried again after they failed. */
const DETAIL_RETRY_MS = 30000;

type ClassicDetail = typeof classicDetail;

/** A hidden tab gets no animation frames, which MapLibre needs to load a style; startup clocks wait with it. */
const tabHidden = (): boolean => document.visibilityState === 'hidden';

/**
 * Once a custom WebGL layer has failed, this scene and every later one in the session draw the route tip, vehicle and
 * backdrop with MapLibre's own layers. `?simplemap=1` starts that way, to compare on a device whose WebGL misbehaves.
 */
let plainLayersOnly = typeof location !== 'undefined' && new URLSearchParams(location.search).get('simplemap') === '1';

function cssColor([red, green, blue]: readonly [number, number, number]): string {
  return `rgb(${Math.round(red * 255)}, ${Math.round(green * 255)}, ${Math.round(blue * 255)})`;
}

async function loadBaseStyleOrClassic(id: MapStyleId): Promise<BaseStyle> {
  try {
    return await loadBaseStyle(id);
  } catch (error) {
    if (id === 'classic') throw error;
    console.warn(`map style "${id}" is unavailable, using the offline style`, error);
    return loadBaseStyle('classic');
  }
}

const settingsWithLanguage = { en: new WeakMap<FilmSettings, FilmSettings>(), ko: new WeakMap<FilmSettings, FilmSettings>() };

/** 'auto' map names resolved to the app language; one stable object per (settings, language) so identity checks still skip no-op updates. */
function withMapLanguage(settings: FilmSettings): FilmSettings {
  if (settings.labelLanguage !== 'auto') return settings;
  const language = getLanguage();
  const cache = settingsWithLanguage[language];
  let resolved = cache.get(settings);
  if (!resolved) {
    resolved = { ...settings, labelLanguage: language };
    cache.set(settings, resolved);
  }
  return resolved;
}

export class MapScene {
  /**
   * Resolves once the style and custom layers are ready. Rejects when the style is refused, does not load in time
   * or `opts.signal` aborts; the map it had begun is removed before it rejects.
   */
  static async create(opts: SceneOptions): Promise<MapScene> {
    const startedAt = performance.now();
    const limits = (): StartupLimits => ({
      signal: opts.signal,
      timeoutMs: Math.max(0, STARTUP_TIMEOUT_MS - (performance.now() - startedAt)),
      paused: tabHidden,
    });
    const base = await settledWithinLimits(loadBaseStyleOrClassic(opts.settings.style), limits(), 'map style download');
    const scene = new MapScene(opts, base);
    try {
      await styleLoaded(scene.mapInstance, limits());
    } catch (error) {
      scene.destroy();
      throw error;
    }
    scene.onStyleLoad();
    return scene;
  }

  private readonly mapInstance: MapLibreMap;
  private readonly photos: PhotoResolver | undefined;
  private readonly backdrop = new SpaceBackdrop((error) => this.abandonCustomLayers(error));
  private readonly live = new LiveOverlay(LAYER.liveTip, LAYER.vehicle, (error) => this.abandonCustomLayers(error));
  /** Photo markers, kept so a style swap can restore them without redrawing. */
  private readonly images = new Map<string, RasterImage>();
  private readonly failedPhotos = new Set<string>();
  private readonly mapClickCallbacks = new Set<(lngLat: [number, number]) => void>();
  private readonly stopClickCallbacks = new Set<(stopIndex: number) => void>();

  private base: BaseStyle;
  private settings: FilmSettings;
  private requestedSettings: FilmSettings;
  private unresolvedSettings: FilmSettings;
  private readonly unsubscribeLanguage: () => void;
  private settingsTask: Promise<void> | null = null;
  private atlas: CountryAtlas | null;
  private atlasTask: Promise<void> | null = null;
  private interactive: boolean;
  /** Style loaded, sources resolved: data and state calls are safe. */
  private ready = false;
  private destroyed = false;
  /** The context was lost with a loaded style, which has to be laid out again once the context is back. */
  private restyleOnRestore = false;
  /** Route tip and vehicle go through MapLibre's own layers and the custom layers are left out; see `plainLayersOnly`. */
  private plain = plainLayersOnly;
  /** Added to every frame's zoom, so a container of any size shows the ground the frame was planned to show. */
  private zoomOffset = 0;
  private readonly redrawChannel = new MessageChannel();
  private redrawQueued = false;
  /** renderedIdle calls currently waiting. */
  private idleWaits = 0;
  private followUpRedraws = 0;

  private stops: readonly Stop[] = [];
  private legs: readonly Leg[] = [];
  private legPaths: LegPath[] = [];
  private readonly pathCache = new WeakMap<LngLat[], LegPath>();
  /** Country feature ids per stop; null until computed for the current stops. */
  private stopCountries: (readonly number[])[] | null = null;
  private routeData: FeatureCollection = EMPTY_COLLECTION;
  private stopsData: FeatureCollection = EMPTY_COLLECTION;
  private needsFlagAtlas = false;
  private photosData: FeatureCollection = EMPTY_COLLECTION;
  private dataRevision = 0;
  private styledRevision = 0;
  private countriesInStyle = false;

  private routeSource: GeoJSONSource | null = null;
  private trailSource: GeoJSONSource | null = null;
  private liveSource: GeoJSONSource | null = null;
  private stopsSource: GeoJSONSource | null = null;
  private photosSource: GeoJSONSource | null = null;
  private vehicleSource: GeoJSONSource | null = null;

  // Objects below are mutated in place every frame and handed to MapLibre again; nothing is allocated per frame.
  private readonly partial = new PartialPath();
  private readonly lineFeature: Feature<LineString> = {
    type: 'Feature',
    properties: {},
    geometry: { type: 'LineString', coordinates: this.partial.coordinates },
  };
  private readonly overlapFeature: Feature<LineString> = {
    type: 'Feature',
    properties: { part: OVERLAP_PART },
    geometry: { type: 'LineString', coordinates: [] },
  };
  /** What the live source was last handed and how much of that is on screen; the overlay draws the difference. */
  private readonly liveSent: LiveMark = { path: null, vertex: 0, distance: 0, tip: [0, 0] };
  private readonly liveLanded: LiveMark = { path: null, vertex: 0, distance: 0, tip: [0, 0] };
  private liveInFlight = false;
  private liveDirty = false;
  private readonly liveFeatures: Feature[] = [];
  private readonly liveData: FeatureCollection = { type: 'FeatureCollection', features: this.liveFeatures };
  private readonly vehicleProperties = { image: '', bearing: 0, size: 1 };
  private readonly vehicleFeature: Feature<Point> = { type: 'Feature', properties: this.vehicleProperties, geometry: { type: 'Point', coordinates: [0, 0] } };
  private readonly vehicleFeatures: Feature[] = [];
  private readonly vehicleData: FeatureCollection = { type: 'FeatureCollection', features: this.vehicleFeatures };
  private readonly camera = { center: [0, 0] as LngLat, zoom: 0, bearing: 0, pitch: 0 };
  private readonly routeTarget = { source: ROUTE_SOURCE, id: 0 };
  private readonly countryTarget = { source: COUNTRIES_SOURCE, id: 0 };

  private frame: FrameState | null = null;
  /** The last frame drew every leg and stop; films edited afterwards stay fully drawn. */
  private frameShowsAll = true;
  private cameraApplied = false;
  private applyingCamera = false;
  private appliedDone = new Int8Array(0);
  private appliedActiveLeg = -2;
  /** Leg whose committed pieces are in the trail source, and how many of them. */
  private trailPath: LegPath | null = null;
  private trailChunks = 0;
  private appliedActiveProgress = -1;
  private appliedLiveLine = false;
  private detail: ClassicDetail | null = null;
  private detailState: 'off' | 'loading' | 'added' | 'shown' = 'off';
  private detailTask: Promise<void> | null = null;
  private detailRetryAt = 0;
  private appliedReached = 0;
  private appliedActiveStop = -1;
  private appliedVisited = new Set<number>();
  private pendingVisited = new Set<number>();

  private constructor(options: SceneOptions, base: BaseStyle) {
    this.base = base;
    this.atlas = base.atlas;
    this.unresolvedSettings = options.settings;
    this.settings = withMapLanguage(options.settings);
    this.requestedSettings = this.settings;
    this.unsubscribeLanguage = subscribeLanguage(() => {
      if (this.unresolvedSettings.labelLanguage === 'auto') void this.setSettings(this.unresolvedSettings);
    });
    this.interactive = options.interactive;
    this.photos = options.photos;
    this.backdrop.setColors(base.palette);
    options.container.style.backgroundColor = cssColor(base.palette.space);
    this.live.setLine(options.settings.lineColor, options.settings.lineWidth);
    this.live.setGlobe(options.settings.projection === 'globe');
    this.mapInstance = new MapLibreMap({
      container: options.container,
      style: this.composeCurrentStyle(),
      center: [100, 30],
      zoom: 1.4,
      // Handlers are always attached so setInteractive can turn them on later.
      interactive: true,
      attributionControl: false,
      fadeDuration: 0,
      pixelRatio: options.pixelRatio,
      canvasContextAttributes: { preserveDrawingBuffer: options.preserveDrawingBuffer ?? false },
      localIdeographFontFamily: LOCAL_IDEOGRAPH_FONT_FAMILY,
      maxPitch: 80,
      refreshExpiredTiles: false,
    });
    const map = this.mapInstance;
    map.setMissingStyleImageResolver(this.resolveImage);
    map.on('click', this.handleClick);
    map.on('mousemove', this.handleMouseMove);
    map.on('movestart', this.handleMoveStart);
    map.on('zoom', this.syncDetail);
    map.on('data', this.queueRedraw);
    map.on('sourcedata', this.handleSourceData);
    this.redrawChannel.port1.onmessage = () => {
      this.redrawQueued = false;
      if (this.idleWaits === 0 || this.destroyed) return;
      map.redraw();
      // Loaded yet not idle: label placement or a draped layer wants one more frame. It is taken now instead of at
      // the next display refresh; the cap keeps a map that never settles from spinning.
      if (this.idleWaits > 0 && map.loaded() && this.followUpRedraws++ < MAX_FOLLOW_UP_REDRAWS) this.queueRedraw();
    };
    map.on('error', this.handleError);
    map.on('webglcontextlost', this.handleContextLost);
    map.on('webglcontextrestored', this.handleContextRestored);
    this.setInteractive(options.interactive);
  }

  /** Underlying maplibregl.Map (typed loosely so callers need not import maplibre). */
  get map(): unknown {
    return this.mapInstance;
  }

  /** Applies style/projection/terrain/line/label changes; resolves when the new style is ready. */
  async setSettings(requested: FilmSettings): Promise<void> {
    this.unresolvedSettings = requested;
    const s = withMapLanguage(requested);
    this.requestedSettings = s;
    if (this.settingsTask) return this.settingsTask;
    if (s === this.settings || this.destroyed) return;
    this.settingsTask = this.drainSettings();
    return this.settingsTask;
  }

  /** Replaces route, stop and photo data. Cheap to call on every edit. */
  setFilm(film: Film): void {
    const stopsChanged = film.stops !== this.stops;
    if (!stopsChanged && film.legs === this.legs) return;
    this.stops = film.stops;
    this.legs = film.legs;
    if (stopsChanged) this.rebuildStopData();
    this.rebuildRouteData();
    this.dataRevision++;
    if (this.ready) this.pushFilmData(stopsChanged);
  }

  /** Moves the camera and updates drawn progress + vehicle. Must be cheap: called every animation frame. */
  applyFrame(f: FrameState): void {
    if (this.destroyed) return;
    this.frame = f;
    const camera = this.camera;
    const next = f.camera;
    const zoom = next.zoom + this.zoomOffset;
    if (
      !this.cameraApplied ||
      camera.zoom !== zoom ||
      camera.bearing !== next.bearing ||
      camera.pitch !== next.pitch ||
      camera.center[0] !== next.center[0] ||
      camera.center[1] !== next.center[1]
    ) {
      camera.center[0] = next.center[0];
      camera.center[1] = next.center[1];
      camera.zoom = zoom;
      camera.bearing = next.bearing;
      camera.pitch = next.pitch;
      this.applyingCamera = true;
      this.mapInstance.jumpTo(camera);
      this.applyingCamera = false;
      this.cameraApplied = true;
    }
    if (this.ready) this.syncProgress(true);
  }

  /** Resolves when tiles for the current camera are loaded and a frame has been rendered. */
  async renderedIdle(timeoutMs = 15000): Promise<void> {
    if (this.destroyed) return;
    const map = this.mapInstance;
    await new Promise<void>((resolve) => {
      let finished = false;
      const finish = (timedOut: boolean) => {
        if (finished) return;
        finished = true;
        this.idleWaits--;
        clearTimeout(deadline);
        clearInterval(slowPump);
        map.off('idle', onIdle);
        map.off('remove', onRemove);
        if (timedOut) console.warn(`map did not settle within ${timeoutMs} ms; continuing with what is drawn`);
        resolve();
      };
      const onIdle = () => {
        if (this.settingsTask || this.atlasTask || this.detailTask || !this.advanceLive()) return;
        // Revealing restyles layers, so the finished frame is the one at the next idle.
        if (this.revealDetail()) return;
        finish(false);
      };
      const onRemove = () => finish(false);
      const deadline = window.setTimeout(() => finish(true), timeoutMs);
      // Safety net for work that raises no data event while the tab is hidden and gets no animation frames.
      const slowPump = window.setInterval(this.queueRedraw, 250);
      map.on('idle', onIdle);
      map.on('remove', onRemove);
      this.idleWaits++;
      this.followUpRedraws = 0;
      this.queueRedraw();
    });
  }

  /**
   * While someone waits in renderedIdle, frames are drawn by hand as soon as data arrives instead of at the next
   * display refresh: an export finishes each frame in a few milliseconds rather than two refreshes, and a hidden
   * tab, which gets no animation frames at all, still makes progress. Message ports are not throttled like timers.
   */
  private readonly queueRedraw = (): void => {
    if (this.redrawQueued || this.idleWaits === 0) return;
    this.redrawQueued = true;
    this.redrawChannel.port2.postMessage(null);
  };

  /** Container CSS pixels for a coordinate. */
  project(lngLat: [number, number]): [number, number] {
    const point = this.mapInstance.project(lngLat);
    return [point.x, point.y];
  }

  unproject(point: [number, number]): [number, number] {
    const lngLat = this.mapInstance.unproject(point);
    return [lngLat.lng, lngLat.lat];
  }

  getCanvas(): HTMLCanvasElement {
    return this.mapInstance.getCanvas();
  }

  /**
   * Lays the map out at its container's current size. `frameScale` is container pixels per pixel of the viewport the
   * frames are planned for; the camera zooms by its log2, so any container size shows the same ground.
   */
  fitContainer(frameScale: number): void {
    if (this.destroyed || !(frameScale > 0)) return;
    const map = this.mapInstance;
    map.resize();
    const zoomOffset = Math.log2(frameScale);
    const shift = zoomOffset - this.zoomOffset;
    if (shift === 0) return;
    this.zoomOffset = zoomOffset;
    // Whatever the camera shows now, a frame or the user's own view, it keeps showing at the new size.
    map.jumpTo({ zoom: map.getZoom() + shift });
  }

  /** Enables/disables user pan/zoom/rotate (off during playback). */
  setInteractive(on: boolean): void {
    this.interactive = on;
    const map = this.mapInstance;
    for (const handler of [map.scrollZoom, map.boxZoom, map.dragRotate, map.dragPan, map.keyboard, map.doubleClickZoom, map.touchZoomRotate, map.touchPitch]) {
      if (on) handler.enable();
      else handler.disable();
    }
    map.getCanvas().style.cursor = on ? '' : 'default';
  }

  /** Click on empty map in interactive mode. */
  onMapClick(cb: (lngLat: [number, number]) => void): () => void {
    this.mapClickCallbacks.add(cb);
    return () => this.mapClickCallbacks.delete(cb);
  }

  /** Click on a stop point in interactive mode. */
  onStopClick(cb: (stopIndex: number) => void): () => void {
    this.stopClickCallbacks.add(cb);
    return () => this.stopClickCallbacks.delete(cb);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.unsubscribeLanguage();
    this.ready = false;
    this.mapClickCallbacks.clear();
    this.stopClickCallbacks.clear();
    this.images.clear();
    this.redrawChannel.port1.close();
    this.redrawChannel.port2.close();
    this.mapInstance.remove();
  }

  // ---- settings -------------------------------------------------------------------------------

  /** Applies the latest requested settings; calls arriving meanwhile are folded into the same run. */
  private async drainSettings(): Promise<void> {
    try {
      // do/while: the first await must come before `finally`, or the task would be cleared before it is stored.
      do {
        await this.applySettings(this.requestedSettings);
      } while (this.requestedSettings !== this.settings && !this.destroyed);
    } finally {
      this.settingsTask = null;
      if (!this.destroyed) this.mapInstance.triggerRepaint();
    }
  }

  private async applySettings(next: FilmSettings): Promise<void> {
    const previous = this.settings;
    this.settings = next;
    const map = this.mapInstance;
    if (next.lineColor !== previous.lineColor || next.lineWidth !== previous.lineWidth) this.live.setLine(next.lineColor, next.lineWidth);
    if (next.projection !== previous.projection) this.live.setGlobe(next.projection === 'globe');

    // Compared with the style on screen rather than the last request, so a style whose download failed is tried
    // again on the next settings change. The current style keeps drawing while the new one downloads.
    if (next.style !== this.base.id) {
      const base = await loadBaseStyleOrClassic(next.style);
      if (this.destroyed) return;
      if (base.id !== this.base.id) {
        try {
          await this.swapStyle(base);
        } catch (error) {
          if (this.destroyed || base.id === 'classic') throw error;
          console.warn(`map style "${base.id}" could not be shown, using the offline style`, error);
          await this.swapStyle(await loadBaseStyle('classic'));
        }
        return;
      }
    }
    if (!this.ready) return;

    const base = this.base;
    if (next.projection !== previous.projection) map.setProjection({ type: next.projection });
    if (next.terrain3d !== previous.terrain3d) {
      map.setTerrain(next.terrain3d ? TERRAIN_SPEC : null);
      applyReliefVisibility(map, base, next);
    }
    if (next.lineColor !== previous.lineColor || next.lineWidth !== previous.lineWidth || next.lineStyle !== previous.lineStyle) {
      applyLineSettings(map, base.palette, next);
      if (next.lineStyle !== previous.lineStyle) {
        // Solid legs are drawn in pieces, dashed ones whole: lay the active leg out again.
        this.appliedActiveProgress = -1;
        this.syncProgress(false);
      }
    }
    if (next.pointColor !== previous.pointColor) applyPointColor(map, next);
    if (next.showLabels !== previous.showLabels) applyLabelVisibility(map, next);
    if (next.labelLanguage !== previous.labelLanguage) {
      applyLabelLanguage(map, base.style.layers, next.labelLanguage);
      if (this.detail && (this.detailState === 'added' || this.detailState === 'shown')) applyLabelLanguage(map, this.detail.DETAIL_LAYERS, next.labelLanguage);
    }
    if (next.countryFill !== previous.countryFill || next.countryFillColor !== previous.countryFillColor) {
      applyCountryFill(map, base, next);
      this.syncCountries();
    }
  }

  /** Replaces the style on the map; rejects when the new one is refused or never loads. */
  private async swapStyle(base: BaseStyle): Promise<void> {
    const map = this.mapInstance;
    this.ready = false;
    this.base = base;
    this.atlas ??= base.atlas;
    if (this.atlas && this.needsFlagAtlas) this.rebuildStopData();
    this.backdrop.setColors(base.palette);
    map.getContainer().style.backgroundColor = cssColor(base.palette.space);
    const loaded = styleLoaded(map, { timeoutMs: STARTUP_TIMEOUT_MS, paused: tabHidden });
    map.setStyle(this.composeCurrentStyle(), { diff: false });
    // destroy() during the swap must not leave setSettings callers waiting.
    await Promise.race([loaded, map.once('remove')]);
    if (!this.destroyed) this.onStyleLoad();
  }

  private composeCurrentStyle() {
    this.styledRevision = this.dataRevision;
    this.countriesInStyle = this.atlas !== null;
    return composeStyle(this.base, this.settings, {
      route: this.routeData,
      live: this.liveData,
      stops: this.stopsData,
      vehicle: this.vehicleData,
      photos: this.photosData,
      countries: this.atlas ? this.atlas.shapes : EMPTY_COLLECTION,
      reachedStops: this.appliedReached,
      activeStop: this.appliedActiveStop,
    });
  }

  private onStyleLoad(): void {
    const map = this.mapInstance;
    if (!this.plain) {
      map.addLayer(this.live.tipLayer, LAYER.stopPoints);
      map.addLayer(this.live.vehicleLayer, LAYER.stopPhotos);
      map.addLayer(this.backdrop);
    }
    this.routeSource = map.getSource<GeoJSONSource>(ROUTE_SOURCE) ?? null;
    this.trailSource = map.getSource<GeoJSONSource>(TRAIL_SOURCE) ?? null;
    this.liveSource = map.getSource<GeoJSONSource>(LIVE_SOURCE) ?? null;
    this.stopsSource = map.getSource<GeoJSONSource>(STOPS_SOURCE) ?? null;
    this.photosSource = map.getSource<GeoJSONSource>(PHOTOS_SOURCE) ?? null;
    this.vehicleSource = map.getSource<GeoJSONSource>(VEHICLE_SOURCE) ?? null;

    // A new style starts without feature state, trail pieces, close-up layers or anything on its way to the live source.
    this.appliedDone.fill(-1);
    this.appliedVisited.clear();
    this.appliedActiveLeg = -2;
    this.trailPath = null;
    this.trailChunks = 0;
    this.liveInFlight = false;
    this.liveDirty = false;
    this.liveSent.path = null;
    this.liveLanded.path = null;
    // Its global state is what the style document says, which after a lost context is not what was set last.
    this.appliedReached = -1;
    this.appliedActiveStop = -2;
    this.detailState = 'off';
    this.ready = true;

    if (this.styledRevision !== this.dataRevision) this.pushFilmData(true);
    else this.syncProgress(false);
    this.syncCountries();
    this.syncDetail();
    if (this.plain) this.pushVehicle();
  }

  // ---- film data ------------------------------------------------------------------------------

  private rebuildStopData(): void {
    const stopFeatures: Feature<Point>[] = [];
    const photoFeatures: Feature<Point>[] = [];
    this.needsFlagAtlas = false;
    this.stops.forEach((stop, index) => {
      const geometry: Point = { type: 'Point', coordinates: stop.lngLat };
      const hasPhoto = stop.photoIds.length > 0;
      const properties: { index: number; name: string; hasPhoto: boolean; flag?: string } = { index, name: stop.name, hasPhoto };
      if (index > 0) {
        const flag = flagImageId(stop.countryCode) ?? flagImageId(this.atlas?.codeAt(stop.lngLat));
        if (flag) properties.flag = flag;
        else if (!this.atlas) this.needsFlagAtlas = true;
      }
      stopFeatures.push({ type: 'Feature', geometry, properties });
      if (hasPhoto) {
        photoFeatures.push({ type: 'Feature', geometry, properties: { index, image: photoImageId(stop.photoIds[0], stop.photoIds.length > 1) } });
      }
    });
    this.stopsData = { type: 'FeatureCollection', features: stopFeatures };
    this.photosData = { type: 'FeatureCollection', features: photoFeatures };
    this.stopCountries = null;
  }

  private rebuildRouteData(): void {
    const stops = this.stops;
    const stopById = new Map<string, Stop>();
    for (const stop of stops) stopById.set(stop.id, stop);
    const features: Feature<LineString>[] = [];
    this.legPaths = this.legs.map((leg, index) => {
      let path: LegPath | undefined;
      if (leg.geometry.length >= 2) {
        path = this.pathCache.get(leg.geometry);
        if (!path) {
          path = buildLegPath(leg.geometry);
          this.pathCache.set(leg.geometry, path);
        }
      } else {
        // Not routed yet: a straight line between its stops stands in.
        const from = stopById.get(leg.from) ?? stops[index];
        const to = stopById.get(leg.to) ?? stops[index + 1];
        path = buildLegPath(from && to ? [from.lngLat, to.lngLat] : []);
      }
      features.push({ type: 'Feature', id: index + 1, properties: {}, geometry: { type: 'LineString', coordinates: path.coordinates } });
      return path;
    });
    this.routeData = { type: 'FeatureCollection', features };
    if (this.appliedDone.length < this.legPaths.length) this.appliedDone = new Int8Array(this.legPaths.length);
  }

  private pushFilmData(stopsChanged: boolean): void {
    this.routeSource?.setData(this.routeData);
    if (stopsChanged) {
      this.stopsSource?.setData(this.stopsData);
      this.photosSource?.setData(this.photosData);
    }
    // Feature ids are leg positions, so every leg's state is stale after an edit.
    this.appliedDone.fill(-1);
    this.appliedActiveLeg = -2;
    this.syncProgress(false);
    if (stopsChanged) this.syncCountries();
  }

  // ---- per-frame state ------------------------------------------------------------------------

  /**
   * Pushes the frame's progress to the map, touching only what changed since the last call.
   * `fresh` is true for a frame that just arrived; false re-applies the remembered one to new data or a new style.
   */
  private syncProgress(fresh: boolean): void {
    const map = this.mapInstance;
    const frame = this.frame;
    const showAll = frame === null || (!fresh && this.frameShowsAll);
    const legCount = this.legPaths.length;
    const stopCount = this.stops.length;
    const appliedDone = this.appliedDone;

    let activeLeg = -1;
    let activeProgress = 0;
    let everyLegDone = true;
    for (let index = 0; index < legCount; index++) {
      const progress = showAll ? 1 : (frame.legProgress[index] ?? 0);
      const done = progress >= LEG_DONE_THRESHOLD ? 1 : 0;
      if (appliedDone[index] !== done) {
        appliedDone[index] = done;
        this.routeTarget.id = index + 1;
        map.setFeatureState(this.routeTarget, done ? DONE : NOT_DONE);
      }
      if (!done) {
        everyLegDone = false;
        if (activeLeg < 0 && progress > 0) {
          activeLeg = index;
          activeProgress = progress;
        }
      }
    }

    const reached = showAll ? stopCount : Math.min(Math.max(frame.reachedStops, 0), stopCount);
    if (fresh && frame) this.frameShowsAll = everyLegDone && reached >= stopCount;
    const activeStop = frame && frame.activeStop !== null ? frame.activeStop : -1;
    if (reached !== this.appliedReached) {
      this.appliedReached = reached;
      map.setGlobalStateProperty(STATE_REACHED_STOPS, reached);
      this.syncVisited();
    }
    if (activeStop !== this.appliedActiveStop) {
      this.appliedActiveStop = activeStop;
      map.setGlobalStateProperty(STATE_ACTIVE_STOP, activeStop);
    }

    const vehicle = frame ? frame.vehicle : null;
    const showVehicle = vehicle !== null && vehicle.kind !== 'none';
    let liveChanged = false;
    let overlayChanged = false;

    if (activeLeg !== this.appliedActiveLeg) {
      this.appliedActiveLeg = activeLeg;
      this.appliedActiveProgress = -1;
      this.partial.reset(activeLeg >= 0 ? this.legPaths[activeLeg] : null);
      if (activeLeg < 0) this.syncTrail(null, 0, 0);
      liveChanged = true;
    }
    const drawn = this.live.vehicle;
    const vehicleMoved = showVehicle && (drawn.lngLat[0] !== vehicle.lngLat[0] || drawn.lngLat[1] !== vehicle.lngLat[1]);
    if (activeLeg >= 0 && (activeProgress !== this.appliedActiveProgress || vehicleMoved)) {
      this.appliedActiveProgress = activeProgress;
      const path = this.legPaths[activeLeg];
      // Dashes restart wherever a line starts, so a dashed leg stays in one piece.
      const chunkSize = this.settings.lineStyle === 'dashed' ? 0 : chunkSizeFor(path.coordinates.length);
      const chunks = chunkSize > 0 ? Math.floor(vertexIndexAt(path, activeProgress * path.length) / chunkSize) : 0;
      this.syncTrail(path, chunks, chunkSize);
      this.partial.update(activeProgress, showVehicle && vehicle.legIndex === activeLeg ? vehicle.lngLat : null, chunks * chunkSize);
      liveChanged = true;
    }
    const showLine = this.partial.coordinates.length >= 2;
    if (showLine !== this.appliedLiveLine) {
      this.appliedLiveLine = showLine;
      liveChanged = true;
    }

    // The vehicle never goes through the map's worker: the overlay draws it in the frame the camera moves in.
    if (showVehicle) {
      if (vehicleMoved || drawn.kind !== vehicle.kind || drawn.bearing !== vehicle.bearing || drawn.altitude !== vehicle.altitude) {
        drawn.kind = vehicle.kind as DrawableVehicle;
        drawn.lngLat[0] = vehicle.lngLat[0];
        drawn.lngLat[1] = vehicle.lngLat[1];
        drawn.bearing = vehicle.bearing;
        drawn.altitude = vehicle.altitude;
        overlayChanged = true;
      }
    } else if (drawn.kind !== null) {
      drawn.kind = null;
      overlayChanged = true;
    }

    if (liveChanged) {
      const features = this.liveFeatures;
      features.length = 0;
      if (activeLeg >= 0 && this.overlapFeature.geometry.coordinates.length >= 2) features.push(this.overlapFeature);
      if (showLine) features.push(this.lineFeature);
      this.liveDirty = true;
    }
    this.flushLive();
    this.syncTipPatch();
    if (overlayChanged && this.plain) this.pushVehicle();
    // The camera may be standing still while the vehicle or the tip moves.
    if (liveChanged || overlayChanged) map.triggerRepaint();
  }

  /**
   * Hands the live line to the map, one version at a time: while one is on its way through the worker the next
   * waits, so it is always known exactly how far the line on screen reaches and the overlay can draw the rest.
   * Without the overlay there is no rest to draw, and every version is handed over as soon as it exists.
   */
  private flushLive(): void {
    const settled = this.liveSettled();
    if (!this.liveDirty || (!settled && !this.plain)) return;
    this.liveDirty = false;
    this.liveInFlight = true;
    const sent = this.liveSent;
    const partial = this.partial;
    sent.path = this.appliedLiveLine ? this.legPaths[this.appliedActiveLeg] : null;
    sent.vertex = partial.lastVertex;
    sent.distance = partial.distance;
    sent.tip[0] = partial.tip[0];
    sent.tip[1] = partial.tip[1];
    this.liveSource?.setData(this.liveData);
  }

  /** Moves the live line along after something that may have brought it on screen. True when nothing is left on its way. */
  private advanceLive(): boolean {
    this.flushLive();
    this.syncTipPatch();
    return !this.liveInFlight;
  }

  /** True when everything handed to the live source is on screen; notices the moment the map has caught up. */
  private liveSettled(): boolean {
    if (this.liveInFlight && this.ready && this.mapInstance.isSourceLoaded(LIVE_SOURCE)) {
      this.liveInFlight = false;
      copyMark(this.liveSent, this.liveLanded);
    }
    return !this.liveInFlight;
  }

  /** Tells the overlay which stretch of the active leg the map's own line is still missing. */
  private syncTipPatch(): void {
    const upToDate = !this.liveInFlight && !this.liveDirty;
    // Dashes are laid out along the whole line by the map; a stretch drawn apart from it could not continue them.
    const wanted = this.appliedLiveLine && !upToDate && !this.plain && this.settings.lineStyle !== 'dashed';
    planTipPatch(this.live.patch, wanted ? this.legPaths[this.appliedActiveLeg] : null, this.partial, this.liveLanded);
  }

  /**
   * Brings the committed pieces of the leg being drawn to `chunks`, sending the map only the pieces that changed.
   * The newest piece is repeated in the live source (without casing) so the line has no gap while the map loads it.
   */
  private syncTrail(path: LegPath | null, chunks: number, chunkSize: number): void {
    const restart = path !== this.trailPath;
    if (!restart && chunks === this.trailChunks) return;
    const diff: GeoJSONSourceDiff = {};
    let held = this.trailChunks;
    if (restart) {
      if (held > 0) diff.removeAll = true;
      this.trailPath = path;
      held = 0;
    }
    if (path && chunks > held) {
      diff.add = [];
      for (let index = held; index < chunks; index++) {
        const coordinates = path.coordinates.slice(index * chunkSize, (index + 1) * chunkSize + 1);
        diff.add.push({ type: 'Feature', id: index + 1, properties: {}, geometry: { type: 'LineString', coordinates } });
      }
    } else if (chunks < held) {
      diff.remove = [];
      for (let id = chunks + 1; id <= held; id++) diff.remove.push(id);
    }
    this.trailChunks = chunks;
    this.overlapFeature.geometry.coordinates = path && chunks > 0 ? path.coordinates.slice((chunks - 1) * chunkSize, chunks * chunkSize + 1) : [];
    if (diff.removeAll || diff.add || diff.remove) this.trailSource?.updateData(diff);
  }

  /** The plain stand-in for the overlay's vehicle: a map point, which reaches the screen through the worker like the line. */
  private pushVehicle(): void {
    const drawn = this.live.vehicle;
    const features = this.vehicleFeatures;
    features.length = 0;
    if (drawn.kind !== null) {
      const coordinates = this.vehicleFeature.geometry.coordinates;
      coordinates[0] = drawn.lngLat[0];
      coordinates[1] = drawn.lngLat[1];
      const properties = this.vehicleProperties;
      properties.image = vehicleImageId(drawn.kind);
      properties.bearing = drawn.bearing;
      properties.size = 1 + (MAX_ALTITUDE_SCALE - 1) * Math.min(Math.max(drawn.altitude, 0), 1);
      features.push(this.vehicleFeature);
    }
    this.vehicleSource?.setData(this.vehicleData);
  }

  // ---- custom layer failure -------------------------------------------------------------------

  /**
   * A custom layer threw, left a WebGL error or lost its context. Real mobile GPUs differ in ways no test here can
   * reach, so instead of drawing nothing the scene switches to plain map layers for good.
   */
  private abandonCustomLayers(error: unknown): void {
    if (this.plain || this.destroyed) return;
    this.plain = true;
    if (!plainLayersOnly) {
      plainLayersOnly = true;
      console.warn('custom map layers failed; the route and vehicle are drawn with plain map layers from now on', error);
    }
    // Never from inside MapLibre's render or event dispatch, where the failure was met.
    queueMicrotask(() => this.dropCustomLayers());
  }

  private dropCustomLayers(): void {
    if (this.destroyed) return;
    const map = this.mapInstance;
    // A style still loading has none yet and is not given any.
    if (this.ready) {
      for (const layerId of [LAYER.liveTip, LAYER.vehicle, this.backdrop.id]) {
        if (map.getLayer(layerId)) map.removeLayer(layerId);
      }
    }
    this.live.patch.path = null;
    this.liveDirty = true;
    this.flushLive();
    this.pushVehicle();
    map.triggerRepaint();
  }

  // ---- visited countries ----------------------------------------------------------------------

  private syncCountries(): void {
    if (!this.ready || (!this.needsFlagAtlas && !countryFillVisible(this.base, this.settings))) return;
    const atlas = this.atlas;
    if (!atlas) {
      if (this.stops.length === 0 || this.atlasTask) return;
      this.atlasTask = loadCountryAtlas()
        .then(
          (loaded) => {
            this.atlas = loaded;
            if (!this.destroyed && this.needsFlagAtlas) {
              this.rebuildStopData();
              this.stopsSource?.setData(this.stopsData);
            }
          },
          (error: unknown) => console.warn('country shapes are unavailable; visited countries stay unfilled', error),
        )
        .finally(() => {
          this.atlasTask = null;
          if (this.destroyed) return;
          if (this.atlas) this.syncCountries();
          this.mapInstance.triggerRepaint();
        });
      return;
    }
    if (!this.countriesInStyle) {
      this.mapInstance.getSource<GeoJSONSource>(COUNTRIES_SOURCE)?.setData(atlas.shapes);
      this.countriesInStyle = true;
    }
    this.stopCountries ??= this.stops.map((stop) => {
      const byCode = stop.countryCode ? atlas.idsForCode(stop.countryCode) : [];
      if (byCode.length > 0) return byCode;
      const containing = atlas.idAt(stop.lngLat);
      return containing ? [containing] : [];
    });
    this.syncVisited();
  }

  private syncVisited(): void {
    const stopCountries = this.stopCountries;
    if (!this.ready || !stopCountries || !countryFillVisible(this.base, this.settings)) return;
    const map = this.mapInstance;
    const applied = this.appliedVisited;
    const next = this.pendingVisited;
    next.clear();
    const reached = Math.min(this.appliedReached, stopCountries.length);
    for (let index = 0; index < reached; index++) {
      for (const id of stopCountries[index]) next.add(id);
    }
    const target = this.countryTarget;
    for (const id of applied) {
      if (next.has(id)) continue;
      target.id = id;
      map.setFeatureState(target, NOT_VISITED);
    }
    for (const id of next) {
      if (applied.has(id)) continue;
      target.id = id;
      map.setFeatureState(target, VISITED);
    }
    this.appliedVisited = next;
    this.pendingVisited = applied;
  }

  // ---- images ---------------------------------------------------------------------------------

  /** Called by MapLibre for any icon the style references but does not have yet. */
  private readonly resolveImage = (imageId: string): void | Promise<void> => {
    const known = this.images.get(imageId);
    if (known) {
      this.addImage(imageId, known);
      return;
    }
    const vehicle = parseVehicleImageId(imageId);
    if (vehicle) {
      this.addImage(imageId, renderVehicleIcon(vehicle, this.mapInstance.getPixelRatio()));
      return;
    }
    if (imageId.startsWith('flag:')) {
      return renderFlagMarker(imageId, this.mapInstance.getPixelRatio()).then(
        (image) => { if (!this.destroyed) this.addImage(imageId, image); },
        (error: unknown) => console.warn(`could not load destination ${imageId}`, error),
      );
    }
    const photo = parsePhotoImageId(imageId);
    if (!photo || !this.photos || this.failedPhotos.has(photo.photoId)) return;
    return this.photos(photo.photoId).then(
      (bitmap) => {
        if (this.destroyed) return;
        if (bitmap) this.addImage(imageId, renderPhotoMarker(bitmap, photo.stacked, this.mapInstance.getPixelRatio()));
        else this.failedPhotos.add(photo.photoId);
      },
      (error: unknown) => {
        this.failedPhotos.add(photo.photoId);
        console.warn(`photo ${photo.photoId} could not be loaded for its map marker`, error);
      },
    );
  };

  private addImage(imageId: string, image: RasterImage): void {
    this.images.set(imageId, image);
    const map = this.mapInstance;
    if (map.style && !map.hasImage(imageId)) map.addImage(imageId, image.data, { pixelRatio: image.pixelRatio });
  }

  // ---- interaction ----------------------------------------------------------------------------

  private stopIndexAt(point: { x: number; y: number }): number {
    if (!this.ready) return -1;
    const hits = this.mapInstance.queryRenderedFeatures(
      [
        [point.x - CLICK_SLOP, point.y - CLICK_SLOP],
        [point.x + CLICK_SLOP, point.y + CLICK_SLOP],
      ],
      { layers: STOP_HIT_LAYERS },
    );
    const index = hits.length > 0 ? Number(hits[0].properties.index) : -1;
    return Number.isInteger(index) ? index : -1;
  }

  private readonly handleClick = (event: MapMouseEvent): void => {
    if (!this.interactive) return;
    const stopIndex = this.stopIndexAt(event.point);
    if (stopIndex >= 0) {
      for (const callback of this.stopClickCallbacks) callback(stopIndex);
      return;
    }
    const lngLat = event.lngLat.wrap();
    for (const callback of this.mapClickCallbacks) callback([lngLat.lng, lngLat.lat]);
  };

  private readonly handleMouseMove = (event: MapMouseEvent): void => {
    if (!this.interactive || this.stopClickCallbacks.size === 0) return;
    this.mapInstance.getCanvas().style.cursor = this.stopIndexAt(event.point) >= 0 ? 'pointer' : '';
  };

  /** Anything but our own jumpTo moved the camera (a gesture, a resize, a caller using the map directly), so the next frame must set it again. */
  private readonly handleMoveStart = (): void => {
    if (!this.applyingCamera) this.cameraApplied = false;
  };

  private readonly handleSourceData = (event: MapSourceDataEvent): void => {
    if (event.sourceId === LIVE_SOURCE) {
      // The `metadata` event comes just before the one that starts the tiles reloading; the source looks loaded for
      // that instant although nothing new is on screen yet.
      if (this.liveInFlight && event.sourceDataType !== 'metadata') this.advanceLive();
    } else if (event.sourceId === CLASSIC_DETAIL_SOURCE) {
      this.revealDetail();
    }
  };

  private readonly handleError = (event: ErrorEvent & { sourceId?: string }): void => {
    console.warn('map error:', event.error?.message ?? event);
    // Removing a source from inside its own event would pull it out from under MapLibre's dispatch.
    if (event.sourceId === CLASSIC_DETAIL_SOURCE) queueMicrotask(() => this.dropDetail());
  };

  private readonly handleContextLost = (): void => {
    this.restyleOnRestore = this.ready;
    this.ready = false;
    this.abandonCustomLayers(new Error('the WebGL context was lost'));
  };

  /**
   * MapLibre rebuilds the style from a snapshot taken at the loss: new source objects, no feature state, global state
   * as the document had it. The scene lays its own style out again instead, as it would for a new one.
   */
  private readonly handleContextRestored = (): void => {
    if (!this.restyleOnRestore || this.destroyed) return;
    this.restyleOnRestore = false;
    this.swapStyle(this.base).catch((error: unknown) => console.warn('the map could not be drawn again after its WebGL context was lost', error));
  };

  // ---- classic close-up -----------------------------------------------------------------------

  private readonly syncDetail = (): void => {
    // Cached tiles raise no event when the camera returns to them.
    if (this.detailState === 'added') this.revealDetail();
    const colors = this.base.palette.atlas;
    if (this.detailState !== 'off' || !this.ready || !colors) return;
    if (this.mapInstance.getZoom() < CLASSIC_DETAIL_MIN_ZOOM || performance.now() < this.detailRetryAt) return;
    this.detailState = 'loading';
    const style = this.base;
    // Loaded on demand so a film that never zooms in costs neither the code nor a single request.
    this.detailTask = import('./classicDetail')
      .then((detail) => {
        this.detail = detail;
        if (this.destroyed || !this.ready || this.base !== style || this.detailState !== 'loading') return;
        detail.addClassicDetail(this.mapInstance, this.settings.labelLanguage, colors);
        this.detailState = 'added';
      })
      .catch((error: unknown) => {
        console.warn('close-up map detail is unavailable; the atlas stays as it is', error);
        this.dropDetail();
      })
      .finally(() => {
        this.detailTask = null;
        if (!this.destroyed) this.mapInstance.triggerRepaint();
      });
  };

  /** Lets the close-up land cover the atlas once its tiles for the view have arrived. True when it just did. */
  private revealDetail(): boolean {
    if (this.detailState !== 'added' || !this.detail || !this.ready) return false;
    const map = this.mapInstance;
    if (map.getZoom() < CLASSIC_DETAIL_MIN_ZOOM || !map.isSourceLoaded(CLASSIC_DETAIL_SOURCE)) return false;
    this.detail.revealClassicDetail(map);
    this.detailState = 'shown';
    return true;
  }

  private dropDetail(): void {
    this.detailRetryAt = performance.now() + DETAIL_RETRY_MS;
    const shown = this.detailState === 'added' || this.detailState === 'shown';
    this.detailState = 'off';
    if (shown && this.detail && this.ready && !this.destroyed) this.detail.removeClassicDetail(this.mapInstance);
  }
}
