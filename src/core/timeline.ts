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

interface MoveTiming {
  start: number;
  end: number;
  startSlope: number;
  endSlope: number;
}

interface MotionPlan {
  moves: MoveTiming[];
}

interface CameraTransition {
  start: number;
  end: number;
  from: ProjectedView;
  to: ProjectedView;
  anchorX: number;
  anchorY: number;
  startSpan: number;
  endSpan: number;
  startVelocityX: number;
  startVelocityY: number;
  endVelocityX: number;
  endVelocityY: number;
}

interface CameraPlan {
  width: number;
  height: number;
  holds: ProjectedView[];
  overview: ProjectedView;
  legFrames: ProjectedView[];
  followZooms: Float64Array;
  introStart: ProjectedView;
  introEnd: ProjectedView;
  outro: FlightPath | null;
  entries: (CameraTransition | null)[];
  exits: (CameraTransition | null)[];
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
  leadPosition: PathPosition;
  followView: ProjectedView;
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

const OVERVIEW_PADDING = 0.13;
const LEG_FILL = 2 / 3;

function projectedFit(bounds: Bounds, viewport: Viewport): ProjectedView {
  const fitted = fitBounds(bounds, viewport, Math.min(viewport.width, viewport.height) * OVERVIEW_PADDING);
  return {
    x: mercatorX(unwrapLongitude(fitted.center[0], (bounds[0][0] + bounds[1][0]) / 2)),
    y: mercatorY(fitted.center[1]),
    zoom: fitted.zoom,
  };
}

const MIN_CAMERA_ZOOM = 0.5;
const MAX_CAMERA_ZOOM = 16;

function distanceZoomOffset(meters: number): number {
  return clamp(0.35 - 0.45 * Math.log10(Math.max(meters / 1000, 1) / 30), -0.6, 0.6);
}

function fitLeg(path: Pick<PreparedPath, 'bounds' | 'length'>, viewport: Viewport): ProjectedView {
  const left = mercatorX(path.bounds[0][0]);
  const right = mercatorX(path.bounds[1][0]);
  const top = mercatorY(path.bounds[1][1]);
  const bottom = mercatorY(path.bounds[0][1]);
  const x = (left + right) / 2;
  const y = (top + bottom) / 2;
  const minimumSpan = path.length < 300 ? 600 / (EARTH_CIRCUMFERENCE * Math.cos(latitudeFromMercator(y) * Math.PI / 180)) : 0;
  const width = Math.max(right - left, minimumSpan);
  const height = Math.max(bottom - top, minimumSpan);
  const scale = Math.min(viewport.width * LEG_FILL / (512 * width), viewport.height * LEG_FILL / (512 * height));
  return { x, y, zoom: clamp(Math.log2(scale), MIN_CAMERA_ZOOM, MAX_CAMERA_ZOOM) };
}

function createCameraPlan(film: Film, stops: LngLat[], paths: PreparedPath[], bounds: Bounds, viewport: Viewport): CameraPlan {
  const followZooms = new Float64Array(paths.length);
  const stopZooms = film.legs.some((leg) => leg.camera === 'follow') ? stops.map((stop, index) => {
    let nearestDistance = Infinity;
    for (let neighbour = 0; neighbour < stops.length; neighbour++) {
      if (neighbour !== index) nearestDistance = Math.min(nearestDistance, distanceMeters(stop, stops[neighbour]!));
    }
    const diameter = nearestDistance / (EARTH_CIRCUMFERENCE * Math.cos(stop[1] * Math.PI / 180));
    return Number.isFinite(nearestDistance) && nearestDistance > 0
      ? clamp(Math.log2(Math.min(viewport.width, viewport.height) * 0.8 / (512 * diameter)) + distanceZoomOffset(nearestDistance), 2, 15)
      : 7;
  }) : [];
  const legFrames = paths.map((path, index): ProjectedView => {
    const leg = film.legs[index]!;
    if (leg.camera === 'follow') {
      followZooms[index] = leg.zoom ?? Math.min(stopZooms[index]!, stopZooms[index + 1]!);
      return { x: mercatorX(stops[index]![0]), y: mercatorY(stops[index]![1]), zoom: followZooms[index]! };
    }
    const frame = leg.camera === 'overview' ? projectedFit(path.bounds, viewport) : fitLeg(path, viewport);
    frame.zoom = leg.zoom ?? clamp(frame.zoom, MIN_CAMERA_ZOOM, MAX_CAMERA_ZOOM);
    return frame;
  });
  const holds = stops.map((stop, index): ProjectedView => {
    const arrivingLeg = Math.max(0, index - 1);
    const frame = legFrames[arrivingLeg];
    const stopZoom = film.stops[index]!.zoom;
    if (stopZoom !== null || !frame || film.legs[arrivingLeg]!.camera === 'follow') {
      return { x: mercatorX(stop[0]), y: mercatorY(stop[1]), zoom: stopZoom ?? frame?.zoom ?? 7 };
    }
    return frame;
  });
  let overview: ProjectedView;
  if (stops.length === 0) overview = { x: mercatorX(0), y: mercatorY(20), zoom: 1.2 };
  else if (stops.length === 1) overview = { x: holds[0]!.x, y: holds[0]!.y, zoom: 5 };
  else overview = projectedFit(bounds, viewport);
  const first = legFrames[0] ?? holds[0] ?? overview;
  return {
    width: viewport.width, height: viewport.height, holds, overview, legFrames, followZooms,
    introStart: first, introEnd: first, outro: null,
    entries: new Array<CameraTransition | null>(paths.length).fill(null),
    exits: new Array<CameraTransition | null>(paths.length).fill(null),
  };
}

function createMotionPlan(timeline: Timeline, paths: PreparedPath[]): MotionPlan {
  const moves: MoveTiming[] = new Array(paths.length);
  for (const segment of timeline.segments) {
    if (segment.kind === 'move') moves[segment.legIndex!] = { start: segment.start, end: segment.end, startSlope: 0, endSlope: 0 };
  }
  for (let index = 0; index < moves.length - 1; index++) {
    const move = moves[index]!;
    const next = moves[index + 1]!;
    if (move.end === next.start) {
      const speed = paths[index]!.length / (move.end - move.start);
      const nextSpeed = paths[index + 1]!.length / (next.end - next.start);
      const sharedSpeed = speed + nextSpeed === 0 ? 0 : 2 * speed * nextSpeed / (speed + nextSpeed);
      move.endSlope = speed === 0 ? 0 : sharedSpeed / speed;
      next.startSlope = nextSpeed === 0 ? 0 : sharedSpeed / nextSpeed;
    }
  }
  return { moves };
}

function cameraViewAt(film: Film, data: TimelineData, legIndex: number, time: number): ProjectedView {
  if (film.legs[legIndex]!.camera !== 'follow') return data.camera.legFrames[legIndex]!;
  const move = data.motion!.moves[legIndex]!;
  const progress = interpolateHermite(0, 1, move.startSlope, move.endSlope, clamp((time - move.start) / (move.end - move.start), 0, 1));
  positionAt(data.paths[legIndex]!, progress, data.position);
  return { x: mercatorX(data.position.longitude), y: mercatorY(data.position.latitude), zoom: data.camera.followZooms[legIndex]! };
}

function travelPositionAt(data: TimelineData, timeline: Timeline, time: number, output: PathPosition): void {
  const moves = data.motion!.moves;
  const segment = segmentAt(timeline, clamp(time, 0, moves[moves.length - 1]?.end ?? 0));
  if (segment.kind === 'move') {
    const index = segment.legIndex!;
    const move = moves[index]!;
    const progress = interpolateHermite(0, 1, move.startSlope, move.endSlope, clamp((time - move.start) / (move.end - move.start), 0, 1));
    positionAt(data.paths[index]!, progress, output);
    return;
  }
  const stop = data.stops[segment.kind === 'hold' ? segment.stopIndex! : segment.kind === 'intro' ? 0 : data.stops.length - 1];
  output.longitude = stop?.[0] ?? 0;
  output.latitude = stop?.[1] ?? 20;
}

function followCenterAt(data: TimelineData, timeline: Timeline, time: number, output: ProjectedView): void {
  let longitude = 0;
  let latitude = 0;
  let currentX = 0;
  let currentY = 0;
  for (let index = 0; index < 5; index++) {
    travelPositionAt(data, timeline, time + index * 0.12, data.leadPosition);
    longitude += data.leadPosition.longitude;
    latitude += data.leadPosition.latitude;
    if (index === 0) {
      currentX = mercatorX(data.leadPosition.longitude);
      currentY = mercatorY(data.leadPosition.latitude);
    }
  }
  const scale = 512 * Math.pow(2, output.zoom);
  const horizontalLead = data.camera.width * 0.1999 / scale;
  const verticalLead = data.camera.height * 0.1999 / scale;
  output.x = clamp(mercatorX(longitude / 5), currentX - horizontalLead, currentX + horizontalLead);
  output.y = clamp(mercatorY(latitude / 5), currentY - verticalLead, currentY + verticalLead);
}

function createCameraTransition(film: Film, data: TimelineData, start: number, end: number, from: ProjectedView, to: ProjectedView, fromLeg: number | null, toLeg: number | null): CameraTransition {
  const stop = data.stops[toLeg ?? fromLeg! + 1]!;
  const transition: CameraTransition = {
    start, end, from, to, anchorX: mercatorX(stop[0]), anchorY: mercatorY(stop[1]),
    startSpan: Math.pow(2, -from.zoom), endSpan: Math.pow(2, -to.zoom),
    startVelocityX: 0, startVelocityY: 0, endVelocityX: 0, endVelocityY: 0,
  };
  for (const side of ['start', 'end'] as const) {
    const legIndex = side === 'start' ? fromLeg : toLeg;
    if (legIndex === null || film.legs[legIndex]!.camera !== 'follow') continue;
    const move = data.motion!.moves[legIndex]!;
    const time = side === 'start' ? start : end;
    const beforeTime = Math.max(move.start, time - 0.0001);
    const afterTime = Math.min(move.end, time + 0.0001);
    const before = cameraViewAt(film, data, legIndex, beforeTime);
    const after = cameraViewAt(film, data, legIndex, afterTime);
    const velocityX = (after.x - before.x) / (afterTime - beforeTime);
    const velocityY = (after.y - before.y) / (afterTime - beforeTime);
    if (side === 'start') {
      transition.startVelocityX = velocityX;
      transition.startVelocityY = velocityY;
    } else {
      transition.endVelocityX = velocityX;
      transition.endVelocityY = velocityY;
    }
  }
  return transition;
}

function configureCameraTransitions(film: Film, data: TimelineData, timeline: Timeline): void {
  const moves = data.motion!.moves;
  const camera = data.camera;
  const held = new Array<boolean>(film.stops.length).fill(false);
  for (const segment of timeline.segments) if (segment.kind === 'hold') held[segment.stopIndex!] = true;
  if (held[0]) camera.introEnd = camera.holds[0]!;
  for (let index = 0; index < moves.length; index++) {
    const move = moves[index]!;
    const edge = Math.min(0.45, (move.end - move.start) * 0.45);
    if (held[index]) {
      const end = move.start + edge;
      camera.entries[index] = createCameraTransition(film, data, move.start, end, camera.holds[index]!, cameraViewAt(film, data, index, end), null, index);
    }
    if (held[index + 1]) {
      const start = move.end - edge;
      camera.exits[index] = createCameraTransition(film, data, start, move.end, cameraViewAt(film, data, index, start), camera.holds[index + 1]!, index, null);
    }
    const next = moves[index + 1];
    if (next && move.end === next.start) {
      const halfWindow = Math.min(edge, (next.end - next.start) * 0.45);
      const start = move.end - halfWindow;
      const end = move.end + halfWindow;
      const transition = createCameraTransition(film, data, start, end, cameraViewAt(film, data, index, start), cameraViewAt(film, data, index + 1, end), index, index + 1);
      camera.exits[index] = transition;
      camera.entries[index + 1] = transition;
    }
  }
  if (film.stops.length > 0) {
    const lastStop = film.stops.length - 1;
    let finalView = held[lastStop] || moves.length === 0 ? camera.holds[lastStop]! : cameraViewAt(film, data, moves.length - 1, moves[moves.length - 1]!.end);
    if (film.legs[film.legs.length - 1]?.camera === 'auto') {
      finalView = { ...finalView };
      followCenterAt(data, timeline, timeline.duration, finalView);
    }
    camera.outro = createFlight(finalView, camera.overview, { width: camera.width, height: camera.height });
  }
}

function transitionCameraAt(transition: CameraTransition, time: number, output: ProjectedView): void {
  const duration = transition.end - transition.start;
  const progress = clamp((time - transition.start) / duration, 0, 1);
  output.zoom = mix(transition.from.zoom, transition.to.zoom, ease(progress));
  const span = Math.pow(2, -output.zoom);
  // Interpolating screen-space offsets around the shared stop keeps it visible while the lens changes scale.
  output.x = transition.anchorX + interpolateHermite((transition.from.x - transition.anchorX) / transition.startSpan,
    (transition.to.x - transition.anchorX) / transition.endSpan, transition.startVelocityX * duration / transition.startSpan,
    transition.endVelocityX * duration / transition.endSpan, progress) * span;
  output.y = transition.anchorY + interpolateHermite((transition.from.y - transition.anchorY) / transition.startSpan,
    (transition.to.y - transition.anchorY) / transition.endSpan, transition.startVelocityY * duration / transition.startSpan,
    transition.endVelocityY * duration / transition.endSpan, progress) * span;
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
    leadPosition: { longitude: 0, latitude: 0 },
    followView: { x: 0, y: 0, zoom: 0 },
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
const CLOSE_UP_ZOOM = 8;
const CLOSE_UP_SPEED = 0.85;
const DETAIL_ZOOM = 10;
const DETAIL_SPEED = 0.8;

function travelSpeed(film: Film, data: TimelineData, index: number, meters: number): number {
  const leg = film.legs[index]!;
  let zoom = data.camera.legFrames[index]!.zoom;
  if (leg.zoom === null && !leg.drawn && leg.camera !== 'follow' && leg.geometry.length > 2) {
    // Keep the original stop-to-stop timing even if a wider route arrives during playback.
    const [x, y] = film.stops[index]!.lngLat;
    const to = film.stops[index + 1]!.lngLat;
    const endX = unwrapLongitude(to[0], x);
    const bounds: Bounds = [[Math.min(x, endX), Math.min(y, to[1])], [Math.max(x, endX), Math.max(y, to[1])]];
    zoom = leg.camera === 'overview' ? projectedFit(bounds, data.camera).zoom : fitLeg({ bounds, length: meters }, data.camera).zoom;
  }
  if (zoom < CLOSE_UP_ZOOM) return 1;
  if (zoom >= DETAIL_ZOOM) return DETAIL_SPEED;
  return mix(CLOSE_UP_SPEED, DETAIL_SPEED, (zoom - CLOSE_UP_ZOOM) / (DETAIL_ZOOM - CLOSE_UP_ZOOM));
}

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
      if (leg.duration !== null) {
        append('move', leg.duration, index);
        return;
      }
      const meters = leg.drawn ? data.paths[index]!.length : distanceMeters(stop.lngLat, film.stops[index + 1]!.lngLat);
      const kilometres = meters / 1000;
      const automaticDuration = 1.4 + 0.75 * Math.log10(1 + kilometres) + 0.008 * Math.sqrt(kilometres);
      const speed = travelSpeed(film, data, index, meters);
      append('move', automaticDuration / speed, index);
    }
  });
  if (film.stops.length > 0) append('outro', film.settings.outro ? 3.2 : 0.4);
  const timeline = { duration, segments, legLengths: data.paths.map((path) => path.length), totalDistance: data.prefixDistances[data.paths.length]! };
  data.motion = createMotionPlan(timeline, data.paths);
  configureCameraTransitions(film, data, timeline);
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
    configureCameraTransitions(film, data, timeline);
  }
  if (data.camera.width !== viewport.width || data.camera.height !== viewport.height) {
    data.camera = createCameraPlan(film, data.stops, data.paths, data.bounds, viewport);
    configureCameraTransitions(film, data, timeline);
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
  let automaticCenterWeight = 0;
  let pitch = film.settings.terrain3d ? 35 : 0;
  if (segment.kind === 'intro') {
    interpolateView(cameraPlan.introStart, cameraPlan.introEnd, progress, view);
    if (film.legs[0]?.camera === 'auto') {
      data.followView.zoom = view.zoom;
      followCenterAt(data, timeline, time, data.followView);
      view.x = mix(cameraPlan.introStart.x, data.followView.x, progress);
      view.y = mix(cameraPlan.introStart.y, data.followView.y, progress);
    }
  } else if (segment.kind === 'hold') {
    activeStop = segment.stopIndex!;
    reachedStops = activeStop + 1;
    finishedLegs = activeStop;
    const hold = cameraPlan.holds[activeStop]!;
    interpolateView(hold, hold, 0, view);
    if (film.legs[Math.max(0, activeStop - 1)]?.camera === 'auto') automaticCenterWeight = 1;
    else if (film.legs[activeStop]?.camera === 'auto') automaticCenterWeight = ease(clamp((time - segment.end + 0.45) / 0.45, 0, 1));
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
    if (leg.camera === 'follow') {
      view.x = vehicleX;
      view.y = vehicleY;
      view.zoom = cameraPlan.followZooms[legIndex]!;
    } else {
      const frame = cameraPlan.legFrames[legIndex]!;
      interpolateView(frame, frame, 0, view);
    }
    const entry = cameraPlan.entries[legIndex];
    const exit = cameraPlan.exits[legIndex];
    const transition = entry && time <= entry.end ? entry : exit && time >= exit.start ? exit : null;
    if (leg.camera === 'auto') automaticCenterWeight = 1;
    else if (entry && film.legs[legIndex - 1]?.camera === 'auto' && time <= entry.end) {
      automaticCenterWeight = 1 - ease(clamp((time - move.start) / (entry.end - move.start), 0, 1));
    } else if (exit && film.legs[legIndex + 1]?.camera === 'auto' && time >= exit.start) {
      automaticCenterWeight = ease(clamp((time - exit.start) / (move.end - exit.start), 0, 1));
    }
    if (transition) {
      if (leg.camera === 'auto') view.zoom = mix(transition.from.zoom, transition.to.zoom, ease(clamp((time - transition.start) / (transition.end - transition.start), 0, 1)));
      else {
        transitionCameraAt(transition, time, view);
        if (automaticCenterWeight === 0) keepVisible(view, vehicleX, vehicleY, viewport);
      }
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
    if (film.settings.terrain3d) pitch = 35 * (1 - cameraProgress);
  }
  if (automaticCenterWeight > 0) {
    data.followView.zoom = view.zoom;
    followCenterAt(data, timeline, time, data.followView);
    view.x = mix(view.x, data.followView.x, automaticCenterWeight);
    view.y = mix(view.y, data.followView.y, automaticCenterWeight);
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
