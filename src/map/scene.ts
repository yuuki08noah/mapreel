// OWNER: map agent. Wraps MapLibre; renders route, stops, vehicle, labels, country fill.
import type { Feature, FeatureCollection, LineString, Point } from 'geojson';
import { AttributionControl, MapLibreMap, setWorkerUrl, type GeoJSONSource, type GeoJSONSourceDiff, type MapMouseEvent } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import type { Film, FilmSettings, Leg, LngLat, MapStyleId, PhotoResolver, Stop } from '../core/types';
import type { FrameState } from '../core/timeline';
import type { RasterImage } from './canvas';
import { loadCountryAtlas, type CountryAtlas } from './countries';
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
  TERRAIN_SPEC,
  applyCountryFill,
  applyLabelVisibility,
  applyLineSettings,
  applyPointColor,
  applyReliefVisibility,
  composeStyle,
  countryFillVisible,
} from './layers';
import { parsePhotoImageId, photoImageId, renderPhotoMarker } from './photoMarker';
import { PartialPath, buildLegPath, chunkSizeFor, vertexIndexAt, type LegPath } from './routeGeometry';
import { SpaceBackdrop } from './spaceBackdrop';
import { COUNTRIES_SOURCE, LOCAL_IDEOGRAPH_FONT_FAMILY, loadBaseStyle, type BaseStyle } from './styles';
import { MAX_ALTITUDE_SCALE, VEHICLE_IMAGE_ID, VEHICLE_SHADOW_IMAGE_ID, renderVehicleImage } from './vehicleIcons';

// MapLibre 6 looks for its worker next to its own module, which no bundler output provides.
setWorkerUrl(workerUrl);

export interface MapStyleInfo {
  id: MapStyleId;
  label: string;
  /** true when the style needs network tiles (classic is fully local). */
  remote: boolean;
  /** Small preview swatch color for the picker. */
  swatch: string;
}

export const MAP_STYLES: MapStyleInfo[] = [
  { id: 'classic', label: '기본', remote: false, swatch: '#9fd0ee' },
  { id: 'light', label: '밝게', remote: true, swatch: '#e8e9e6' },
  { id: 'dark', label: '어둡게', remote: true, swatch: '#1d1f24' },
  { id: 'liberty', label: '상세', remote: true, swatch: '#f3dfa8' },
  { id: 'satellite', label: '위성', remote: true, swatch: '#2f5d46' },
  { id: 'outdoor', label: '지형', remote: true, swatch: '#b9d8a0' },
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
}

const DONE = { done: true };
const NOT_DONE = { done: false };
const VISITED = { visited: true };
const NOT_VISITED = { visited: false };
const SKIP_VALIDATION = { validate: false };
/** Progress at which a leg counts as fully drawn and is shown from the static route source. */
const LEG_DONE_THRESHOLD = 1 - 1e-9;
/** Screen pixels the vehicle shadow slides away at full altitude. */
const SHADOW_DRIFT = 16;
const CLICK_SLOP = 6;
/** Extra vehicle size at a fully tilted camera, as a fraction. */
const PITCH_BOOST = 0.5;
const MAX_FOLLOW_UP_REDRAWS = 8;

type VehicleProperties = { icon: string; shadow: string; bearing: number; size: number; shadowSize: number; shadowOpacity: number };

async function loadBaseStyleOrClassic(id: MapStyleId): Promise<BaseStyle> {
  try {
    return await loadBaseStyle(id);
  } catch (error) {
    if (id === 'classic') throw error;
    console.warn(`map style "${id}" is unavailable, using the offline style`, error);
    return loadBaseStyle('classic');
  }
}

export class MapScene {
  /** Resolves once the style and custom layers are ready. */
  static async create(opts: SceneOptions): Promise<MapScene> {
    const base = await loadBaseStyleOrClassic(opts.settings.style);
    const scene = new MapScene(opts, base);
    await scene.mapInstance.once('style.load');
    scene.onStyleLoad();
    return scene;
  }

  private readonly mapInstance: MapLibreMap;
  private readonly photos: PhotoResolver | undefined;
  private readonly backdrop = new SpaceBackdrop();
  /** Generated icons and photo markers, kept so a style swap can restore them without redrawing. */
  private readonly images = new Map<string, RasterImage>();
  private readonly failedPhotos = new Set<string>();
  private readonly mapClickCallbacks = new Set<(lngLat: [number, number]) => void>();
  private readonly stopClickCallbacks = new Set<(stopIndex: number) => void>();

  private base: BaseStyle;
  private settings: FilmSettings;
  private requestedSettings: FilmSettings;
  private settingsTask: Promise<void> | null = null;
  private atlas: CountryAtlas | null;
  private atlasTask: Promise<void> | null = null;
  private interactive: boolean;
  /** Style loaded, sources resolved: data and state calls are safe. */
  private ready = false;
  private destroyed = false;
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
  private photosData: FeatureCollection = EMPTY_COLLECTION;
  private dataRevision = 0;
  private styledRevision = 0;
  private countriesInStyle = false;

  private routeSource: GeoJSONSource | null = null;
  private trailSource: GeoJSONSource | null = null;
  private liveSource: GeoJSONSource | null = null;
  private stopsSource: GeoJSONSource | null = null;
  private photosSource: GeoJSONSource | null = null;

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
  private readonly vehiclePosition: LngLat = [0, 0];
  private readonly vehicleProperties: VehicleProperties = { icon: '', shadow: '', bearing: 0, size: 1, shadowSize: 1, shadowOpacity: 0 };
  private readonly vehicleFeature: Feature<Point, VehicleProperties> = {
    type: 'Feature',
    properties: this.vehicleProperties,
    geometry: { type: 'Point', coordinates: this.vehiclePosition },
  };
  private readonly liveFeatures: Feature[] = [];
  private readonly liveData: FeatureCollection = { type: 'FeatureCollection', features: this.liveFeatures };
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
  private appliedVehicle = false;
  private appliedShadowDrift = 0;
  private appliedReached = 0;
  private appliedActiveStop = -1;
  private appliedVisited = new Set<number>();
  private pendingVisited = new Set<number>();

  private constructor(options: SceneOptions, base: BaseStyle) {
    this.base = base;
    this.atlas = base.atlas;
    this.settings = options.settings;
    this.requestedSettings = options.settings;
    this.interactive = options.interactive;
    this.photos = options.photos;
    this.backdrop.setColors(base.palette);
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
    // Bottom corners belong to the overlay's caption and stats.
    map.addControl(new AttributionControl({ compact: true }), 'top-right');
    map.setMissingStyleImageResolver(this.resolveImage);
    map.on('click', this.handleClick);
    map.on('mousemove', this.handleMouseMove);
    map.on('movestart', this.handleMoveStart);
    map.on('data', this.queueRedraw);
    this.redrawChannel.port1.onmessage = () => {
      this.redrawQueued = false;
      if (this.idleWaits === 0 || this.destroyed) return;
      map.redraw();
      // Loaded yet not idle: label placement or a draped layer wants one more frame. It is taken now instead of at
      // the next display refresh; the cap keeps a map that never settles from spinning.
      if (this.idleWaits > 0 && map.loaded() && this.followUpRedraws++ < MAX_FOLLOW_UP_REDRAWS) this.queueRedraw();
    };
    map.on('error', (event) => console.warn('map error:', event.error?.message ?? event));
    this.setInteractive(options.interactive);
  }

  /** Underlying maplibregl.Map (typed loosely so callers need not import maplibre). */
  get map(): unknown {
    return this.mapInstance;
  }

  /** Applies style/projection/terrain/line/label changes; resolves when the new style is ready. */
  async setSettings(s: FilmSettings): Promise<void> {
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
    if (
      !this.cameraApplied ||
      camera.zoom !== next.zoom ||
      camera.bearing !== next.bearing ||
      camera.pitch !== next.pitch ||
      camera.center[0] !== next.center[0] ||
      camera.center[1] !== next.center[1]
    ) {
      camera.center[0] = next.center[0];
      camera.center[1] = next.center[1];
      camera.zoom = next.zoom;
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
        if (!this.settingsTask && !this.atlasTask) finish(false);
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

  /** Container CSS pixels for a coordinate (canonical viewport space, before any CSS scaling of the host). */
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

  resize(): void {
    this.mapInstance.resize();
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

    // Compared with the style on screen rather than the last request, so a style whose download failed is tried
    // again on the next settings change. The current style keeps drawing while the new one downloads.
    if (next.style !== this.base.id) {
      const base = await loadBaseStyleOrClassic(next.style);
      if (this.destroyed) return;
      if (base.id !== this.base.id) {
        this.ready = false;
        this.base = base;
        this.atlas ??= base.atlas;
        this.backdrop.setColors(base.palette);
        const loaded = map.once('style.load');
        map.setStyle(this.composeCurrentStyle(), { diff: false });
        // destroy() during the swap must not leave setSettings callers waiting forever.
        await Promise.race([loaded, map.once('remove')]);
        if (!this.destroyed) this.onStyleLoad();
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
    if (next.countryFill !== previous.countryFill || next.countryFillColor !== previous.countryFillColor) {
      applyCountryFill(map, base, next);
      this.syncCountries();
    }
  }

  private composeCurrentStyle() {
    this.styledRevision = this.dataRevision;
    this.countriesInStyle = this.atlas !== null;
    return composeStyle(this.base, this.settings, {
      route: this.routeData,
      live: this.liveData,
      stops: this.stopsData,
      photos: this.photosData,
      countries: this.atlas ? this.atlas.shapes : EMPTY_COLLECTION,
      reachedStops: this.appliedReached,
      activeStop: this.appliedActiveStop,
    });
  }

  private onStyleLoad(): void {
    const map = this.mapInstance;
    map.addLayer(this.backdrop);
    this.routeSource = map.getSource<GeoJSONSource>(ROUTE_SOURCE) ?? null;
    this.trailSource = map.getSource<GeoJSONSource>(TRAIL_SOURCE) ?? null;
    this.liveSource = map.getSource<GeoJSONSource>(LIVE_SOURCE) ?? null;
    this.stopsSource = map.getSource<GeoJSONSource>(STOPS_SOURCE) ?? null;
    this.photosSource = map.getSource<GeoJSONSource>(PHOTOS_SOURCE) ?? null;

    // A new style starts without feature state, paint overrides or trail pieces.
    this.appliedDone.fill(-1);
    this.appliedVisited.clear();
    this.appliedShadowDrift = 0;
    this.appliedActiveLeg = -2;
    this.trailPath = null;
    this.trailChunks = 0;
    this.ready = true;

    if (this.styledRevision !== this.dataRevision) this.pushFilmData(true);
    else this.syncProgress(false);
    this.syncCountries();
  }

  // ---- film data ------------------------------------------------------------------------------

  private rebuildStopData(): void {
    const stopFeatures: Feature<Point>[] = [];
    const photoFeatures: Feature<Point>[] = [];
    this.stops.forEach((stop, index) => {
      const geometry: Point = { type: 'Point', coordinates: stop.lngLat };
      stopFeatures.push({ type: 'Feature', geometry, properties: { index, name: stop.name } });
      if (stop.photoIds.length > 0) {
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

    if (activeLeg !== this.appliedActiveLeg) {
      this.appliedActiveLeg = activeLeg;
      this.appliedActiveProgress = -1;
      this.partial.reset(activeLeg >= 0 ? this.legPaths[activeLeg] : null);
      if (activeLeg < 0) this.syncTrail(null, 0, 0);
      liveChanged = true;
    }
    const vehiclePosition = this.vehiclePosition;
    const vehicleMoved = showVehicle && (vehiclePosition[0] !== vehicle.lngLat[0] || vehiclePosition[1] !== vehicle.lngLat[1]);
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

    if (showVehicle) {
      const properties = this.vehicleProperties;
      const icon = VEHICLE_IMAGE_ID[vehicle.kind];
      const altitude = Math.min(Math.max(vehicle.altitude, 0), 1);
      // Icons lie flat on the map, so a tilted camera squashes them; they grow a little to stay readable.
      const tiltBoost = 1 + PITCH_BOOST * (1 - Math.cos((this.camera.pitch * Math.PI) / 180));
      const size = (1 + (MAX_ALTITUDE_SCALE - 1) * altitude) * tiltBoost;
      if (vehicleMoved || !this.appliedVehicle || properties.bearing !== vehicle.bearing || properties.icon !== icon || properties.size !== size) {
        vehiclePosition[0] = vehicle.lngLat[0];
        vehiclePosition[1] = vehicle.lngLat[1];
        properties.icon = icon;
        properties.shadow = VEHICLE_SHADOW_IMAGE_ID[vehicle.kind];
        properties.bearing = vehicle.bearing;
        properties.size = size;
        properties.shadowSize = (1 + 0.2 * altitude) * tiltBoost;
        properties.shadowOpacity = 0.55 - 0.25 * altitude;
        liveChanged = true;
      }
      const drift = Math.round(altitude * SHADOW_DRIFT * 2) / 2;
      if (drift !== this.appliedShadowDrift) {
        this.appliedShadowDrift = drift;
        map.setPaintProperty(LAYER.vehicleShadow, 'icon-translate', [drift * 0.6, drift], SKIP_VALIDATION);
      }
    }
    if (showVehicle !== this.appliedVehicle || showLine !== this.appliedLiveLine) {
      this.appliedVehicle = showVehicle;
      this.appliedLiveLine = showLine;
      liveChanged = true;
    }

    if (liveChanged) {
      const features = this.liveFeatures;
      features.length = 0;
      if (activeLeg >= 0 && this.overlapFeature.geometry.coordinates.length >= 2) features.push(this.overlapFeature);
      if (showLine) features.push(this.lineFeature);
      if (showVehicle) features.push(this.vehicleFeature);
      this.liveSource?.setData(this.liveData);
    }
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

  // ---- visited countries ----------------------------------------------------------------------

  /** Loads the atlas when the fill needs it and marks the countries of reached stops. */
  private syncCountries(): void {
    if (!this.ready || !countryFillVisible(this.base, this.settings)) return;
    const atlas = this.atlas;
    if (!atlas) {
      if (this.stops.length === 0 || this.atlasTask) return;
      this.atlasTask = loadCountryAtlas()
        .then(
          (loaded) => {
            this.atlas = loaded;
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
    const known = this.images.get(imageId) ?? renderVehicleImage(imageId, this.mapInstance.getPixelRatio());
    if (known) {
      this.addImage(imageId, known);
      return;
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
}
