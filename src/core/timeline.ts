import type { Film, LngLat, Vehicle, Viewport } from './types';
import { createFlight, ease, fly, interpolateHermite, interpolateView, keepVisible, mix, type FlightPath, type ProjectedView } from './camera';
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

interface MotionChain {
  firstLeg: number;
  lastLeg: number;
  start: number;
  end: number;
}

interface MoveTiming {
  start: number;
  end: number;
  startSlope: number;
  endSlope: number;
  chain: MotionChain | null;
}

interface MotionPlan {
  moves: MoveTiming[];
}

interface ChainCamera {
  motion: MotionChain;
  tangentX: Float64Array;
  tangentY: Float64Array;
  zoomTimes: Float64Array;
  zoomValues: Float64Array;
  zoomSlopes: Float64Array;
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
  chains: (ChainCamera | null)[];
}

interface TimelineData {
  paths: PreparedPath[];
  stops: LngLat[];
  /** Reported distance per leg (`travelDistanceMeters`) and its running total; movement still follows each path's own length. */
  travelled: Float64Array;
  prefixDistances: Float64Array;
  bounds: Bounds;
  camera: CameraPlan;
  motion: MotionPlan | null;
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

const MAX_AUTOMATIC_ZOOM = 15;

/** Short hops are framed closer and long ones wider: +0.6 zoom for a 3 km hop, about +0.35 at 30 km, -0.5 past 2,000 km. */
function distanceZoomOffset(meters: number): number {
  return clamp(0.35 - 0.45 * Math.log10(Math.max(meters / 1000, 1) / 30), -0.6, 0.6);
}

function createCameraPlan(film: Film, stops: LngLat[], paths: PreparedPath[], bounds: Bounds, viewport: Viewport, motion: MotionPlan | null = null): CameraPlan {
  const holds = stops.map((stop, index): ProjectedView => {
    let nearestDistance = Infinity;
    for (let neighbour = 0; neighbour < stops.length; neighbour++) {
      if (neighbour !== index) nearestDistance = Math.min(nearestDistance, distanceMeters(stop, stops[neighbour]!));
    }
    const projectedDiameter = nearestDistance / (EARTH_CIRCUMFERENCE * Math.cos(stop[1] * Math.PI / 180));
    const automaticZoom = Number.isFinite(nearestDistance) && nearestDistance > 0
      ? clamp(Math.log2(Math.min(viewport.width, viewport.height) * 0.8 / (512 * projectedDiameter)) + distanceZoomOffset(nearestDistance), 2, MAX_AUTOMATIC_ZOOM)
      : 7;
    return { x: mercatorX(stop[0]), y: mercatorY(stop[1]), zoom: film.stops[index]!.zoom ?? automaticZoom };
  });
  let overview: ProjectedView;
  if (stops.length === 0) overview = { x: mercatorX(0), y: mercatorY(20), zoom: 1.2 };
  else if (stops.length === 1) overview = { x: holds[0]!.x, y: holds[0]!.y, zoom: 5 };
  else overview = projectedFit(bounds, viewport);
  const legOverviews = paths.map((path) => projectedFit(path.bounds, viewport));
  return {
    width: viewport.width,
    height: viewport.height,
    holds,
    overview,
    legOverviews,
    flights: paths.map((_, index) => createFlight(holds[index]!, holds[index + 1]!, viewport)),
    intro: holds.length > 0 ? createFlight(overview, holds[0]!, viewport) : null,
    outro: holds.length > 0 ? createFlight(holds[holds.length - 1]!, overview, viewport) : null,
    chains: motion ? createChainCameras(film, holds, legOverviews, motion) : [],
  };
}

function createMotionPlan(timeline: Timeline, paths: PreparedPath[]): MotionPlan {
  const moves: MoveTiming[] = new Array(paths.length);
  for (const segment of timeline.segments) {
    if (segment.kind === 'move') moves[segment.legIndex!] = { start: segment.start, end: segment.end, startSlope: 0, endSlope: 0, chain: null };
  }
  let firstLeg = 0;
  for (let index = 0; index < moves.length; index++) {
    const move = moves[index]!;
    const next = moves[index + 1];
    if (next && move.end === next.start) {
      const speed = paths[index]!.length / (move.end - move.start);
      const nextSpeed = paths[index + 1]!.length / (next.end - next.start);
      const sharedSpeed = speed + nextSpeed === 0 ? 0 : 2 * speed * nextSpeed / (speed + nextSpeed);
      move.endSlope = speed === 0 ? 0 : sharedSpeed / speed;
      next.startSlope = nextSpeed === 0 ? 0 : sharedSpeed / nextSpeed;
    } else {
      const chain: MotionChain = { firstLeg, lastLeg: index, start: moves[firstLeg]!.start, end: move.end };
      for (let legIndex = firstLeg; legIndex <= index; legIndex++) moves[legIndex]!.chain = chain;
      firstLeg = index + 1;
    }
  }
  return { moves };
}

function createChainCameras(film: Film, holds: ProjectedView[], legOverviews: ProjectedView[], motion: MotionPlan): (ChainCamera | null)[] {
  const cameras = new Array<ChainCamera | null>(motion.moves.length).fill(null);
  for (let firstLeg = 0; firstLeg < motion.moves.length;) {
    const chain = motion.moves[firstLeg]!.chain!;
    const count = chain.lastLeg - firstLeg + 1;
    if (count > 1) {
      const tangentX = new Float64Array(count + 1);
      const tangentY = new Float64Array(count + 1);
      const zoomTimes = new Float64Array(count + 2);
      const zoomValues = new Float64Array(count + 2);
      const zoomSlopes = new Float64Array(count + 2);
      zoomTimes[0] = chain.start;
      zoomTimes[count + 1] = chain.end;
      zoomValues[0] = holds[firstLeg]!.zoom;
      zoomValues[count + 1] = holds[chain.lastLeg + 1]!.zoom;
      for (let index = 0; index < count; index++) {
        const legIndex = firstLeg + index;
        const move = motion.moves[legIndex]!;
        const leg = film.legs[legIndex]!;
        const holdZoom = Math.min(holds[legIndex]!.zoom, holds[legIndex + 1]!.zoom);
        zoomTimes[index + 1] = (move.start + move.end) / 2;
        zoomValues[index + 1] = leg.zoom ?? (leg.camera === 'follow' ? clamp(holdZoom, 2, MAX_AUTOMATIC_ZOOM) : Math.min(holdZoom, legOverviews[legIndex]!.zoom - 0.2));
        if (index > 0) {
          const previous = holds[legIndex - 1]!;
          const next = holds[legIndex + 1]!;
          const span = move.end - motion.moves[legIndex - 1]!.start;
          tangentX[index] = (next.x - previous.x) / span;
          tangentY[index] = (next.y - previous.y) / span;
        }
      }
      for (let index = 1; index <= count; index++) {
        const before = zoomTimes[index]! - zoomTimes[index - 1]!;
        const after = zoomTimes[index + 1]! - zoomTimes[index]!;
        const incoming = (zoomValues[index]! - zoomValues[index - 1]!) / before;
        const outgoing = (zoomValues[index + 1]! - zoomValues[index]!) / after;
        if (incoming * outgoing > 0) {
          const incomingWeight = 2 * after + before;
          const outgoingWeight = after + 2 * before;
          zoomSlopes[index] = (incomingWeight + outgoingWeight) / (incomingWeight / incoming + outgoingWeight / outgoing);
        }
      }
      const camera: ChainCamera = { motion: chain, tangentX, tangentY, zoomTimes, zoomValues, zoomSlopes };
      for (let index = firstLeg; index <= chain.lastLeg; index++) cameras[index] = camera;
    }
    firstLeg = chain.lastLeg + 1;
  }
  return cameras;
}

function chainZoomAt(camera: ChainCamera, time: number): number {
  let lower = 0;
  let upper = camera.zoomTimes.length - 1;
  while (upper - lower > 1) {
    const middle = (lower + upper) >>> 1;
    if (camera.zoomTimes[middle]! <= time) lower = middle;
    else upper = middle;
  }
  const duration = camera.zoomTimes[upper]! - camera.zoomTimes[lower]!;
  return interpolateHermite(camera.zoomValues[lower]!, camera.zoomValues[upper]!, camera.zoomSlopes[lower]! * duration,
    camera.zoomSlopes[upper]! * duration, clamp((time - camera.zoomTimes[lower]!) / duration, 0, 1));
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
    travelled[index] = travelDistanceMeters(leg.mode, film.stops[index]!.lngLat, film.stops[index + 1]!.lngLat, leg.geometry, leg.via);
    prefixDistances[index + 1] = prefixDistances[index]! + travelled[index]!;
    west = Math.min(west, path.bounds[0][0]);
    east = Math.max(east, path.bounds[1][0]);
    south = Math.min(south, path.bounds[0][1]);
    north = Math.max(north, path.bounds[1][1]);
  });
  const bounds: Bounds = [[west, south], [east, north]];
  return {
    paths, stops, travelled, prefixDistances, bounds, camera: createCameraPlan(film, stops, paths, bounds, viewport),
    motion: null,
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
    if (kind === 'hold' && seconds <= 0) return;
    const segment: Segment = { kind, start: duration, end: duration + Math.max(kind === 'hold' ? 0 : 0.05, seconds) / pace };
    if (kind === 'hold') segment.stopIndex = index;
    if (kind === 'move') segment.legIndex = index;
    segments.push(segment);
    duration = segment.end;
  };
  append('intro', film.settings.intro && film.settings.title.trim() ? 1.8 : 1.0);
  film.stops.forEach((stop, index) => {
    const arrivalPause = index === film.stops.length - 1 ? 1.2 : 0;
    append('hold', stop.pause ?? arrivalPause + Math.min(2.5, stop.photoIds.length * 0.6), index);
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
  data.motion = createMotionPlan(timeline, data.paths);
  data.camera.chains = createChainCameras(film, data.camera.holds, data.camera.legOverviews, data.motion);
  timelineData.set(timeline, data);
  return timeline;
}

export function frameAt(film: Film, timeline: Timeline, viewport: Viewport, t: number): FrameState {
  let data = timelineData.get(timeline);
  if (!data) {
    data = prepareTimeline(film, viewport);
    timelineData.set(timeline, data);
  }
  if (!data.motion) {
    data.motion = createMotionPlan(timeline, data.paths);
    data.camera.chains = createChainCameras(film, data.camera.holds, data.camera.legOverviews, data.motion);
  }
  if (data.camera.width !== viewport.width || data.camera.height !== viewport.height) {
    data.camera = createCameraPlan(film, data.stops, data.paths, data.bounds, viewport, data.motion);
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
    const move = data.motion.moves[legIndex]!;
    const duration = move.end - move.start;
    const rawProgress = clamp((time - move.start) / duration, 0, 1);
    const progress = interpolateHermite(0, 1, move.startSlope, move.endSlope, rawProgress);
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
    const chained = cameraPlan.chains[legIndex];
    if (chained) {
      const index = legIndex - chained.motion.firstLeg;
      view.x = interpolateHermite(start.x, end.x, chained.tangentX[index]! * duration, chained.tangentX[index + 1]! * duration, rawProgress);
      view.y = interpolateHermite(start.y, end.y, chained.tangentY[index]! * duration, chained.tangentY[index + 1]! * duration, rawProgress);
      const following = Math.sin(Math.PI * rawProgress) ** 2 * 0.5;
      view.x = mix(view.x, vehicleX, following);
      view.y = mix(view.y, vehicleY, following);
      view.zoom = chainZoomAt(chained, time);
      keepVisible(view, vehicleX, vehicleY, viewport);
    } else if (leg.camera === 'follow') {
      view.x = vehicleX;
      view.y = vehicleY;
      const followZoom = leg.zoom ?? clamp(Math.min(start.zoom, end.zoom), 2, MAX_AUTOMATIC_ZOOM);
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
      else {
        const wideZoom = Math.min(start.zoom, end.zoom, cameraPlan.legOverviews[legIndex]!.zoom - 0.5);
        const entering = ease(clamp(progress / 0.2, 0, 1));
        const leaving = ease(clamp((progress - 0.8) / 0.2, 0, 1));
        view.zoom = Math.min(view.zoom, mix(mix(start.zoom, wideZoom, entering), end.zoom, leaving));
      }
      keepVisible(view, vehicleX, vehicleY, viewport);
    }
    if (film.settings.terrain3d) {
      const edge = chained ? Math.min(0.6, (chained.motion.end - chained.motion.start) / 3) : 0;
      const lift = chained ? ease(clamp((time - chained.motion.start) / edge, 0, 1)) * ease(clamp((chained.motion.end - time) / edge, 0, 1)) : envelope;
      pitch = 50 - 15 * lift;
    }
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
