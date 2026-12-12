import type { Film, LngLat, Vehicle, Viewport } from './types';
import { createFlight, ease, fly, interpolateView, keepVisible, mix, type FlightPath, type ProjectedView } from './camera';
import { clamp, distanceMeters, EARTH_CIRCUMFERENCE, fitBounds, latitudeFromMercator, longitudeFromMercator, mercatorX, mercatorY, normalizeLongitude, travelDistanceMeters, unwrapLongitude, type Bounds } from './geo';

export { distanceMeters, fitBounds } from './geo';

export type SegmentKind = 'intro' | 'hold' | 'move' | 'outro';

export interface Segment {
  kind: SegmentKind;
  /** seconds */
  start: number;
  end: number;
  /** hold: the stop held at */
  stopIndex?: number;
  /** move: the leg travelled */
  legIndex?: number;
}

export interface CameraState {
  center: LngLat;
  zoom: number;
  bearing: number;
  pitch: number;
}

export interface Timeline {
  /** Total seconds, including intro/outro. */
  duration: number;
  segments: Segment[];
  /** Meters per leg along its geometry. */
  legLengths: number[];
  /** Meters travelled over the whole route as reported to the viewer: flights count the great-circle distance, not their arc. */
  totalDistance: number;
}

export interface FrameState {
  t: number;
  camera: CameraState;
  /** 0..1 drawn fraction per leg. */
  legProgress: number[];
  vehicle: { lngLat: LngLat; bearing: number; legIndex: number; kind: Vehicle; /** 0..1 lift for flights (peak mid-leg). */ altitude: number } | null;
  /** Number of stops already reached (stops[0..reachedStops-1] show labels/points). */
  reachedStops: number;
  /** Stop currently held at, if any. */
  activeStop: number | null;
  /** Meters travelled so far, as reported to the viewer (see `Timeline.totalDistance`). */
  distanceSoFar: number;
  /** 0..1 opacity of the intro title card. */
  intro: number;
  /** 0..1 opacity of the outro recap card. */
  outro: number;
}

interface PreparedPath {
  longitudes: Float64Array;
  latitudes: Float64Array;
  distances: Float64Array;
  length: number;
  bounds: Bounds;
}

interface CameraPlan {
  width: number;
  height: number;
  holds: ProjectedView[];
  overview: ProjectedView;
  legOverviews: ProjectedView[];
  flights: FlightPath[];
  intro: FlightPath | null;
  outro: FlightPath | null;
}

interface TimelineData {
  paths: PreparedPath[];
  stops: LngLat[];
  /** Reported distance per leg (`travelDistanceMeters`) and its running total; movement still follows each path's own length. */
  travelled: Float64Array;
  prefixDistances: Float64Array;
  bounds: Bounds;
  camera: CameraPlan;
  view: ProjectedView;
  position: PathPosition;
  before: PathPosition;
  after: PathPosition;
}

interface PathPosition {
  longitude: number;
  latitude: number;
}

interface PreparedOverview {
  width: number;
  height: number;
  view: ProjectedView;
  totalDistance: number;
}

const timelineData = new WeakMap<Timeline, TimelineData>();
const overviewData = new WeakMap<Film['legs'], WeakMap<Film['stops'], PreparedOverview>>();

function preparePath(geometry: LngLat[], from: LngLat, to: LngLat): PreparedPath {
  const points = geometry.length > 1 ? geometry : [from, to];
  const longitudes = new Float64Array(points.length);
  const latitudes = new Float64Array(points.length);
  const distances = new Float64Array(points.length);
  let previousLongitude = from[0];
  let west = Infinity;
  let east = -Infinity;
  let south = Infinity;
  let north = -Infinity;
  for (let index = 0; index < points.length; index++) {
    const point = points[index]!;
    const longitude = unwrapLongitude(point[0], previousLongitude);
    longitudes[index] = longitude;
    latitudes[index] = point[1];
    if (index > 0) distances[index] = distances[index - 1]! + distanceMeters(points[index - 1]!, point);
    previousLongitude = longitude;
    west = Math.min(west, longitude);
    east = Math.max(east, longitude);
    south = Math.min(south, point[1]);
    north = Math.max(north, point[1]);
  }
  return { longitudes, latitudes, distances, length: distances[points.length - 1]!, bounds: [[west, south], [east, north]] };
}

function projectedFit(bounds: Bounds, viewport: Viewport): ProjectedView {
  const fitted = fitBounds(bounds, viewport, Math.min(viewport.width, viewport.height) * 0.13);
  return {
    x: mercatorX(unwrapLongitude(fitted.center[0], (bounds[0][0] + bounds[1][0]) / 2)),
    y: mercatorY(fitted.center[1]),
    zoom: fitted.zoom,
  };
}

/** Holds sit this many zoom levels closer than "next stop just in frame", so each place fills the screen. */
const HOLD_ZOOM_BOOST = 1.3;

function createCameraPlan(film: Film, stops: LngLat[], paths: PreparedPath[], bounds: Bounds, viewport: Viewport): CameraPlan {
  const holds = stops.map((stop, index): ProjectedView => {
    let nearestDistance = Infinity;
    for (let neighbour = 0; neighbour < stops.length; neighbour++) {
      if (neighbour !== index) nearestDistance = Math.min(nearestDistance, distanceMeters(stop, stops[neighbour]!));
    }
    const projectedDiameter = nearestDistance / (EARTH_CIRCUMFERENCE * Math.cos(stop[1] * Math.PI / 180));
    const automaticZoom = Number.isFinite(nearestDistance) && nearestDistance > 0
      ? clamp(Math.log2(Math.min(viewport.width, viewport.height) * 0.8 / (512 * projectedDiameter)) + HOLD_ZOOM_BOOST, 4, 14)
      : 9;
    return { x: mercatorX(stop[0]), y: mercatorY(stop[1]), zoom: film.stops[index]!.zoom ?? automaticZoom };
  });
  let overview: ProjectedView;
  if (stops.length === 0) overview = { x: mercatorX(0), y: mercatorY(20), zoom: 1.2 };
  else if (stops.length === 1) overview = { x: holds[0]!.x, y: holds[0]!.y, zoom: 5 };
  else overview = projectedFit(bounds, viewport);
  return {
    width: viewport.width,
    height: viewport.height,
    holds,
    overview,
    legOverviews: paths.map((path) => projectedFit(path.bounds, viewport)),
    flights: paths.map((_, index) => createFlight(holds[index]!, holds[index + 1]!, viewport)),
    intro: holds.length > 0 ? createFlight(overview, holds[0]!, viewport) : null,
    outro: holds.length > 0 ? createFlight(holds[holds.length - 1]!, overview, viewport) : null,
  };
}

function prepareTimeline(film: Film, viewport: Viewport): TimelineData {
  const stops = film.stops.map((stop): LngLat => [stop.lngLat[0], stop.lngLat[1]]);
  const paths = film.legs.map((leg, index) => {
    const path = preparePath(leg.geometry, stops[index]!, stops[index + 1]!);
    const endpoint = path.longitudes.length - 1;
    stops[index + 1] = [path.longitudes[endpoint]!, path.latitudes[endpoint]!];
    return path;
  });
  const travelled = new Float64Array(paths.length);
  const prefixDistances = new Float64Array(paths.length + 1);
  let west = Infinity;
  let east = -Infinity;
  let south = Infinity;
  let north = -Infinity;
  for (const stop of stops) {
    west = Math.min(west, stop[0]);
    east = Math.max(east, stop[0]);
    south = Math.min(south, stop[1]);
    north = Math.max(north, stop[1]);
  }
  paths.forEach((path, index) => {
    const leg = film.legs[index]!;
    travelled[index] = travelDistanceMeters(leg.mode, film.stops[index]!.lngLat, film.stops[index + 1]!.lngLat, leg.geometry);
    prefixDistances[index + 1] = prefixDistances[index]! + travelled[index]!;
    west = Math.min(west, path.bounds[0][0]);
    east = Math.max(east, path.bounds[1][0]);
    south = Math.min(south, path.bounds[0][1]);
    north = Math.max(north, path.bounds[1][1]);
  });
  const bounds: Bounds = [[west, south], [east, north]];
  return {
    paths, stops, travelled, prefixDistances, bounds, camera: createCameraPlan(film, stops, paths, bounds, viewport),
    view: { x: 0, y: 0, zoom: 0 },
    position: { longitude: 0, latitude: 0 },
    before: { longitude: 0, latitude: 0 },
    after: { longitude: 0, latitude: 0 },
  };
}

function positionAt(path: PreparedPath, progress: number, output: PathPosition): void {
  const distance = clamp(progress, 0, 1) * path.length;
  let lower = 0;
  let upper = path.distances.length - 1;
  while (upper - lower > 1) {
    const middle = (lower + upper) >>> 1;
    if (path.distances[middle]! <= distance) lower = middle;
    else upper = middle;
  }
  const span = path.distances[upper]! - path.distances[lower]!;
  const fraction = span === 0 ? 0 : (distance - path.distances[lower]!) / span;
  output.longitude = mix(path.longitudes[lower]!, path.longitudes[upper]!, fraction);
  output.latitude = mix(path.latitudes[lower]!, path.latitudes[upper]!, fraction);
}

function segmentAt(timeline: Timeline, time: number): Segment {
  let lower = 0;
  let upper = timeline.segments.length - 1;
  while (lower < upper) {
    const middle = (lower + upper) >>> 1;
    if (timeline.segments[middle]!.end <= time) lower = middle + 1;
    else upper = middle;
  }
  return timeline.segments[lower]!;
}

function cardOpacity(segment: Segment, time: number, pace: number): number {
  const fade = Math.min(0.4 / pace, (segment.end - segment.start) / 2);
  return ease(clamp(Math.min(time - segment.start, segment.end - time) / fade, 0, 1));
}

/** The recap waits for the camera to reach the overview, then stays up to the last frame. */
function outroCardOpacity(segment: Segment, time: number): number {
  const raw = (time - segment.start) / (segment.end - segment.start);
  return ease(clamp((raw - OUTRO_CAMERA_SHARE) / 0.15, 0, 1));
}

const OUTRO_CAMERA_SHARE = 0.5;

export function buildTimeline(film: Film, viewport: Viewport): Timeline {
  const data = prepareTimeline(film, viewport);
  const segments: Segment[] = [];
  const pace = clamp(film.settings.pace, 0.5, 2);
  let duration = 0;
  const append = (kind: SegmentKind, seconds: number, index?: number): void => {
    const segment: Segment = { kind, start: duration, end: duration + Math.max(0.05, seconds) / pace };
    if (kind === 'hold') segment.stopIndex = index;
    if (kind === 'move') segment.legIndex = index;
    segments.push(segment);
    duration = segment.end;
  };
  append('intro', film.settings.intro && film.settings.title.trim() ? 1.8 : 1.0);
  film.stops.forEach((stop, index) => {
    append('hold', stop.pause ?? Math.min(3, 0.7 + stop.photoIds.length * 0.6), index);
    if (index < film.legs.length) {
      const leg = film.legs[index]!;
      // Timed by the distance between its stops, so a route arriving mid-playback leaves every segment where it was. A drawn path is its own choice.
      const meters = leg.drawn ? data.paths[index]!.length : distanceMeters(stop.lngLat, film.stops[index + 1]!.lngLat);
      const kilometres = meters / 1000;
      const automaticDuration = 1.4 + 0.75 * Math.log10(1 + kilometres) + 0.008 * Math.sqrt(kilometres);
      append('move', leg.duration ?? automaticDuration, index);
    }
  });
  if (film.stops.length > 0) append('outro', film.settings.outro ? 3.2 : 0.4);
  const timeline = { duration, segments, legLengths: data.paths.map((path) => path.length), totalDistance: data.prefixDistances[data.paths.length]! };
  timelineData.set(timeline, data);
  return timeline;
}

export function frameAt(film: Film, timeline: Timeline, viewport: Viewport, t: number): FrameState {
  let data = timelineData.get(timeline);
  if (!data) {
    data = prepareTimeline(film, viewport);
    timelineData.set(timeline, data);
  } else if (data.camera.width !== viewport.width || data.camera.height !== viewport.height) {
    data.camera = createCameraPlan(film, data.stops, data.paths, data.bounds, viewport);
  }
  const time = clamp(t, 0, timeline.duration);
  const segment = segmentAt(timeline, time);
  const progress = ease(clamp((time - segment.start) / (segment.end - segment.start), 0, 1));
  const cameraPlan = data.camera;
  const view = data.view;
  interpolateView(cameraPlan.overview, cameraPlan.overview, 0, view);
  const legProgress = new Array<number>(film.legs.length).fill(0);
  let vehicle: FrameState['vehicle'] = null;
  let reachedStops = 0;
  let activeStop: number | null = null;
  let finishedLegs = 0;
  let distanceSoFar = 0;
  let pitch = 0;
  if (segment.kind === 'intro') {
    if (cameraPlan.intro) fly(cameraPlan.intro, progress, view);
    if (film.settings.terrain3d) pitch = 50 * progress;
  } else if (segment.kind === 'hold') {
    activeStop = segment.stopIndex!;
    reachedStops = activeStop + 1;
    finishedLegs = activeStop;
    const hold = cameraPlan.holds[activeStop]!;
    interpolateView(hold, hold, 0, view);
    if (film.settings.terrain3d) pitch = 50;
  } else if (segment.kind === 'move') {
    const legIndex = segment.legIndex!;
    const leg = film.legs[legIndex]!;
    const path = data.paths[legIndex]!;
    const position = data.position;
    positionAt(path, progress, position);
    const vehicleX = mercatorX(position.longitude);
    const vehicleY = mercatorY(position.latitude);
    reachedStops = legIndex + 1;
    finishedLegs = legIndex;
    legProgress[legIndex] = progress;
    distanceSoFar = data.travelled[legIndex]! * progress;
    const start = cameraPlan.holds[legIndex]!;
    const end = cameraPlan.holds[legIndex + 1]!;
    const envelope = Math.sin(Math.PI * progress) ** 2;
    if (leg.camera === 'follow') {
      view.x = vehicleX;
      view.y = vehicleY;
      const followZoom = leg.zoom ?? clamp(Math.min(start.zoom, end.zoom) + 0.4, 4, 14);
      const entering = ease(clamp(progress / 0.2, 0, 1));
      const leaving = ease(clamp((progress - 0.8) / 0.2, 0, 1));
      view.zoom = mix(mix(start.zoom, followZoom, entering), end.zoom, leaving);
    } else if (leg.camera === 'overview') {
      const overview = cameraPlan.legOverviews[legIndex]!;
      if (progress < 0.25) interpolateView(start, overview, ease(progress / 0.25), view);
      else if (progress > 0.75) interpolateView(overview, end, ease((progress - 0.75) / 0.25), view);
      else interpolateView(overview, overview, 0, view);
    } else {
      fly(cameraPlan.flights[legIndex]!, progress, view);
      view.x = mix(view.x, vehicleX, envelope * 0.5);
      view.y = mix(view.y, vehicleY, envelope * 0.5);
      if (leg.zoom !== null) view.zoom = mix(view.zoom, leg.zoom, envelope);
      keepVisible(view, vehicleX, vehicleY, viewport);
    }
    if (film.settings.terrain3d) pitch = 50 - 15 * envelope;
    if (leg.vehicle !== 'none') {
      const before = data.before;
      const after = data.after;
      const lookAhead = path.length === 0 ? 0 : clamp(path.length * 0.015, 25, 150_000) / path.length;
      positionAt(path, progress - lookAhead, before);
      positionAt(path, progress + lookAhead, after);
      const latitudeBefore = before.latitude * Math.PI / 180;
      const latitudeAfter = after.latitude * Math.PI / 180;
      const longitudeDelta = (after.longitude - before.longitude) * Math.PI / 180;
      const bearing = Math.atan2(Math.sin(longitudeDelta) * Math.cos(latitudeAfter),
        Math.cos(latitudeBefore) * Math.sin(latitudeAfter) - Math.sin(latitudeBefore) * Math.cos(latitudeAfter) * Math.cos(longitudeDelta)) * 180 / Math.PI;
      vehicle = { lngLat: [normalizeLongitude(position.longitude), position.latitude], bearing, legIndex, kind: leg.vehicle, altitude: leg.mode === 'flight' ? Math.sin(Math.PI * progress) : 0 };
    }
  } else {
    reachedStops = film.stops.length;
    finishedLegs = film.legs.length;
    const rawProgress = clamp((time - segment.start) / (segment.end - segment.start), 0, 1);
    const cameraProgress = film.settings.outro ? ease(clamp(rawProgress / OUTRO_CAMERA_SHARE, 0, 1)) : progress;
    if (cameraPlan.outro) fly(cameraPlan.outro, cameraProgress, view);
    if (film.settings.terrain3d) pitch = 50 * (1 - cameraProgress);
  }
  for (let index = 0; index < finishedLegs; index++) legProgress[index] = 1;
  distanceSoFar += data.prefixDistances[finishedLegs]!;
  return {
    t: time,
    camera: { center: [longitudeFromMercator(view.x), latitudeFromMercator(view.y)], zoom: view.zoom, bearing: 0, pitch },
    legProgress,
    vehicle,
    reachedStops,
    activeStop,
    distanceSoFar,
    intro: segment.kind === 'intro' && film.settings.intro && film.settings.title.trim() ? cardOpacity(segment, time, clamp(film.settings.pace, 0.5, 2)) : 0,
    outro: segment.kind === 'outro' && film.settings.outro ? outroCardOpacity(segment, time) : 0,
  };
}

/** Static overview: every leg drawn, camera fitting the whole route. Used while editing. */
export function overviewFrame(film: Film, viewport: Viewport): FrameState {
  let cachedStops = overviewData.get(film.legs);
  let prepared = cachedStops?.get(film.stops);
  if (!prepared || prepared.width !== viewport.width || prepared.height !== viewport.height) {
    const data = prepareTimeline(film, viewport);
    prepared = {
      width: viewport.width,
      height: viewport.height,
      view: data.camera.overview,
      totalDistance: data.prefixDistances[data.paths.length]!,
    };
    if (!cachedStops) {
      cachedStops = new WeakMap();
      overviewData.set(film.legs, cachedStops);
    }
    cachedStops.set(film.stops, prepared);
  }
  const view = prepared.view;
  return {
    t: 0,
    camera: { center: [longitudeFromMercator(view.x), latitudeFromMercator(view.y)], zoom: view.zoom, bearing: 0, pitch: 0 },
    legProgress: new Array<number>(film.legs.length).fill(1),
    vehicle: null,
    reachedStops: film.stops.length,
    activeStop: null,
    distanceSoFar: prepared.totalDistance,
    intro: 0,
    outro: 0,
  };
}
