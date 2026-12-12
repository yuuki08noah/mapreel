import type { LngLat } from '../core/types';
import { distanceMeters, latitudeFromMercator, mercatorY } from '../core/geo';
import { AVOIDED_AIRSPACE } from './avoidedAirspace';
import { continuousLongitude, flightArcPath, greatCirclePath, makeLongitudesContinuous } from './geometry';

const KM_PER_DEGREE = 111.195;
const DEGREES_TO_RADIANS = Math.PI / 180;
const RADIANS_TO_DEGREES = 180 / Math.PI;
const ARC_SEGMENTS = 96;
/** flightArcPath bows 0.15 of the leg to the left; these bows are tried in turn when that runs into avoided airspace. */
const FALLBACK_BOWS = [-0.15, 0.07, -0.07, 0.25, -0.25, 0.35, -0.35];
/** A bowed arc up to this much longer than the great circle, or than the way round, still beats going round. */
const BOW_LENGTH_ALLOWANCE = 1.1;
/** An endpoint this deep inside a ring is in the country itself; rings run up to ~24 km outside the border. */
const COUNTRY_DEPTH_KM = 30;
/** A leg starting or ending in the buffer around a country may only touch that buffer this close to the endpoint. */
const BUFFER_EXIT_KM = 45;
/** Detours keep this far off a ring, on top of FRAME_MARGIN_KM. */
const DETOUR_CLEARANCE_KM = 8;
const FRAME_MARGIN_KM = 5;
/** Detour corners come from each ring's outline coarsened to the leg's length over COARSE_OUTLINE_SHARE, at most
 *  COARSE_OUTLINE_MAX_KM; under COARSE_OUTLINE_MIN_KM they come from the ring itself. Long legs need no coastline detail. */
const COARSE_OUTLINE_SHARE = 250;
const COARSE_OUTLINE_MIN_KM = 5;
const COARSE_OUTLINE_MAX_KM = 30;
const CHUNK_EDGES = 16;
/** Rings this far off the great circle, as a share of its length, are routed round from the first try; on a leg longer
 *  than WORLDWIDE_DETOUR_DEGREES, all of them are. */
const DETOUR_CORRIDOR = 0.3;
const WORLDWIDE_DETOUR_DEGREES = 40;
const DETOUR_MARGIN_DEGREES = 3;
const MAXIMUM_DETOUR_ROUNDS = 4;

type Vector = [number, number, number];

/** A closed polygon in some lng/lat-like plane; vertices counter-clockwise. `seams` marks, by the vertex it ends at, each
 *  edge that only cuts a wide airspace into bands: crossing it does not leave the airspace. */
interface Obstacle {
  xs: Float64Array;
  ys: Float64Array;
  seams: Uint8Array | null;
  /** West, east, south and north of each run of CHUNK_EDGES edges, so a segment can skip most of a long ring at once. */
  chunks: Float64Array;
  west: number;
  east: number;
  south: number;
  north: number;
}

interface AirspaceRing extends Obstacle {
  airspace: number;
}

/** How a leg may cross each ring, from crossingRules; 0 is never. CROSS_FREELY: both endpoints lie in the ring's airspace,
 *  one of them in the country itself. */
const CROSS_FREELY = 1;
/** The leg starts (ends) in the country itself: it leaves (enters) the airspace once, anywhere. The crossings are counted
 *  over all of the airspace's rings, seams left out. */
const CROSS_ONCE_LEAVING = 2;
const CROSS_ONCE_ARRIVING = 3;
/** The leg starts (ends, or both) in the buffer around the country: it may only be inside the ring near those endpoints. */
const CROSS_NEAR_START = 4;
const CROSS_NEAR_END = 5;
const CROSS_NEAR_EITHER = 6;
const NO_EXITS: readonly number[] = [];

interface GreatCircleFrame {
  first: Vector;
  second: Vector;
  pole: Vector;
  spanDegrees: number;
}

function obstacleFrom(xs: Float64Array, ys: Float64Array, seams: Uint8Array | null): Obstacle {
  const count = xs.length;
  const chunks = new Float64Array(4 * Math.ceil(count / CHUNK_EDGES));
  for (let chunk = 0; chunk < chunks.length; chunk += 4) {
    const first = (chunk / 4) * CHUNK_EDGES;
    chunks.set([Infinity, -Infinity, Infinity, -Infinity], chunk);
    for (let step = first - 1; step < Math.min(count, first + CHUNK_EDGES); step++) {
      const index = (step + count) % count;
      chunks[chunk] = Math.min(chunks[chunk], xs[index]);
      chunks[chunk + 1] = Math.max(chunks[chunk + 1], xs[index]);
      chunks[chunk + 2] = Math.min(chunks[chunk + 2], ys[index]);
      chunks[chunk + 3] = Math.max(chunks[chunk + 3], ys[index]);
    }
  }
  let west = Infinity;
  let east = -Infinity;
  let south = Infinity;
  let north = -Infinity;
  for (let chunk = 0; chunk < chunks.length; chunk += 4) {
    west = Math.min(west, chunks[chunk]);
    east = Math.max(east, chunks[chunk + 1]);
    south = Math.min(south, chunks[chunk + 2]);
    north = Math.max(north, chunks[chunk + 3]);
  }
  return { xs, ys, seams, chunks, west, east, south, north };
}

const RINGS: readonly AirspaceRing[] = AVOIDED_AIRSPACE.flatMap((airspace, airspaceIndex) =>
  airspace.rings.map((flat) => {
    const count = flat.length / 2;
    const xs = new Float64Array(count);
    const ys = new Float64Array(count);
    for (let index = 0; index < count; index++) {
      xs[index] = flat[2 * index];
      ys[index] = flat[2 * index + 1];
    }
    let seams: Uint8Array | null = null;
    if (airspace.seams) {
      seams = new Uint8Array(count);
      for (let index = 0, previous = count - 1; index < count; previous = index++) {
        if (xs[index] === xs[previous] && airspace.seams.includes(xs[index])) seams[index] = 1;
      }
    }
    return { ...obstacleFrom(xs, ys, seams), airspace: airspaceIndex };
  }),
);

function planeDistanceKm(ax: number, ay: number, bx: number, by: number): number {
  return Math.hypot((ax - bx) * Math.cos((ay + by) * 0.5 * DEGREES_TO_RADIANS), ay - by) * KM_PER_DEGREE;
}

/** Whole turns to subtract from `longitude` to land on the ring's side of the globe. */
function ringShift(ring: Obstacle, longitude: number): number {
  return 360 * Math.round((longitude - (ring.west + ring.east) / 2) / 360);
}

function obstacleContains(obstacle: Obstacle, x: number, y: number): boolean {
  if (x < obstacle.west || x > obstacle.east || y < obstacle.south || y > obstacle.north) return false;
  const { xs, ys, chunks } = obstacle;
  let inside = false;
  for (let chunk = 0; chunk < chunks.length; chunk += 4) {
    if (chunks[chunk + 1] < x || chunks[chunk + 2] > y || chunks[chunk + 3] < y) continue;
    const first = (chunk / 4) * CHUNK_EDGES;
    for (let index = first; index < Math.min(xs.length, first + CHUNK_EDGES); index++) {
      const previous = index === 0 ? xs.length - 1 : index - 1;
      if (ys[index] > y !== ys[previous] > y && x < xs[index] + ((y - ys[index]) * (xs[previous] - xs[index])) / (ys[previous] - ys[index])) {
        inside = !inside;
      }
    }
  }
  return inside;
}

/** Nearest point on the obstacle's border, seams left out. */
function nearestOnBoundary(obstacle: Obstacle, x: number, y: number): { x: number; y: number; km: number } {
  const { xs, ys, seams } = obstacle;
  const scale = Math.cos(y * DEGREES_TO_RADIANS);
  const nearest = { x, y, km: Infinity };
  for (let index = 0, previous = xs.length - 1; index < xs.length; previous = index++) {
    if (seams?.[index]) continue;
    const startX = (xs[previous] - x) * scale;
    const startY = ys[previous] - y;
    const deltaX = (xs[index] - x) * scale - startX;
    const deltaY = ys[index] - y - startY;
    const lengthSquared = deltaX * deltaX + deltaY * deltaY;
    const along = lengthSquared > 0 ? Math.min(1, Math.max(0, -(startX * deltaX + startY * deltaY) / lengthSquared)) : 0;
    const km = Math.hypot(startX + along * deltaX, startY + along * deltaY) * KM_PER_DEGREE;
    if (km < nearest.km) {
      nearest.x = xs[previous] + along * (xs[index] - xs[previous]);
      nearest.y = ys[previous] + along * (ys[index] - ys[previous]);
      nearest.km = km;
    }
  }
  return nearest;
}

/** Just outside the ring where it is nearest to (x, y): the quickest way out for a leg starting in the ring's buffer. */
function exitCorner(obstacle: Obstacle, x: number, y: number): [number, number] {
  const nearest = nearestOnBoundary(obstacle, x, y);
  const scale = Math.cos(y * DEGREES_TO_RADIANS);
  const awayX = (nearest.x - x) * scale;
  const awayY = nearest.y - y;
  const reach = DETOUR_CLEARANCE_KM / KM_PER_DEGREE / (Math.hypot(awayX, awayY) || 1);
  return [nearest.x + (awayX * reach) / scale, nearest.y + awayY * reach];
}

/** How often segment a→b crosses the obstacle's border, leaving out seams and crossings within BUFFER_EXIT_KM of an exit
 *  ([x, y, ...]); stops counting once past `limit`. */
function crossingCount(obstacle: Obstacle, ax: number, ay: number, bx: number, by: number, exits: readonly number[], limit: number): number {
  const { xs, ys, seams, chunks } = obstacle;
  const minimumX = Math.min(ax, bx);
  const maximumX = Math.max(ax, bx);
  const minimumY = Math.min(ay, by);
  const maximumY = Math.max(ay, by);
  const segmentX = bx - ax;
  const segmentY = by - ay;
  let count = 0;
  for (let chunk = 0; chunk < chunks.length; chunk += 4) {
    if (chunks[chunk + 1] < minimumX || chunks[chunk] > maximumX || chunks[chunk + 3] < minimumY || chunks[chunk + 2] > maximumY) continue;
    const first = (chunk / 4) * CHUNK_EDGES;
    for (let index = first; index < Math.min(xs.length, first + CHUNK_EDGES); index++) {
      if (seams?.[index]) continue;
      const previous = index === 0 ? xs.length - 1 : index - 1;
      const cx = xs[previous];
      const cy = ys[previous];
      const dx = xs[index];
      const dy = ys[index];
      if ((cx < minimumX && dx < minimumX) || (cx > maximumX && dx > maximumX) || (cy < minimumY && dy < minimumY) || (cy > maximumY && dy > maximumY)) continue;
      const sideC = segmentX * (cy - ay) - segmentY * (cx - ax);
      const sideD = segmentX * (dy - ay) - segmentY * (dx - ax);
      if (sideC > 0 === sideD > 0) continue;
      const edgeX = dx - cx;
      const edgeY = dy - cy;
      const sideA = edgeX * (ay - cy) - edgeY * (ax - cx);
      const sideB = edgeX * (by - cy) - edgeY * (bx - cx);
      if (sideA > 0 === sideB > 0) continue;
      const along = sideA / (sideA - sideB);
      let nearExit = false;
      for (let exit = 0; exit < exits.length && !nearExit; exit += 2) {
        nearExit = planeDistanceKm(ax + along * segmentX, ay + along * segmentY, exits[exit], exits[exit + 1]) < BUFFER_EXIT_KM;
      }
      if (!nearExit && ++count > limit) return count;
    }
  }
  return count;
}

/** Where a ring with this rule may be crossed, as flat [x, y, ...] from the leg's start and end points. */
function exitPoints(rule: number, startX: number, startY: number, endX: number, endY: number): readonly number[] {
  if (rule === CROSS_NEAR_START) return [startX, startY];
  if (rule === CROSS_NEAR_END) return [endX, endY];
  return rule === CROSS_NEAR_EITHER ? [startX, startY, endX, endY] : NO_EXITS;
}

function crossingRules(from: LngLat, to: LngLat): Uint8Array {
  const rules = new Uint8Array(RINGS.length);
  const fromInside = new Uint8Array(RINGS.length);
  const toInside = new Uint8Array(RINGS.length);
  // Per airspace: 1 = the endpoint lies in its buffer, 2 = in the country itself, judged by the nearest border of any of its rings.
  const fromDepth = new Uint8Array(AVOIDED_AIRSPACE.length);
  const toDepth = new Uint8Array(AVOIDED_AIRSPACE.length);
  RINGS.forEach((ring, ringIndex) => {
    fromInside[ringIndex] = obstacleContains(ring, from[0] - ringShift(ring, from[0]), from[1]) ? 1 : 0;
    toInside[ringIndex] = obstacleContains(ring, to[0] - ringShift(ring, to[0]), to[1]) ? 1 : 0;
    fromDepth[ring.airspace] ||= fromInside[ringIndex];
    toDepth[ring.airspace] ||= toInside[ringIndex];
  });
  for (const [point, depth] of [[from, fromDepth], [to, toDepth]] as const) {
    depth.forEach((inside, airspace) => {
      if (!inside) return;
      let borderKm = Infinity;
      for (const ring of RINGS) {
        if (ring.airspace === airspace) borderKm = Math.min(borderKm, nearestOnBoundary(ring, point[0] - ringShift(ring, point[0]), point[1]).km);
      }
      if (borderKm >= COUNTRY_DEPTH_KM) depth[airspace] = 2;
    });
  }
  RINGS.forEach((ring, ringIndex) => {
    const { airspace } = ring;
    if (fromDepth[airspace] && toDepth[airspace] && (fromDepth[airspace] === 2 || toDepth[airspace] === 2)) rules[ringIndex] = CROSS_FREELY;
    else if (fromDepth[airspace] === 2) rules[ringIndex] = CROSS_ONCE_LEAVING;
    else if (toDepth[airspace] === 2) rules[ringIndex] = CROSS_ONCE_ARRIVING;
    else if (fromInside[ringIndex] && toInside[ringIndex]) rules[ringIndex] = CROSS_NEAR_EITHER;
    else if (fromInside[ringIndex]) rules[ringIndex] = CROSS_NEAR_START;
    else if (toInside[ringIndex]) rules[ringIndex] = CROSS_NEAR_END;
  });
  return rules;
}

/** Whether (x, y) lies inside the obstacle and farther than BUFFER_EXIT_KM from every exit. A leg from a country's buffer
 *  can run through the country without crossing the ring's border, across a seam or to another point in the buffer. */
function strandedInside(obstacle: Obstacle, x: number, y: number, exits: readonly number[]): boolean {
  for (let exit = 0; exit < exits.length; exit += 2) {
    if (planeDistanceKm(x, y, exits[exit], exits[exit + 1]) < BUFFER_EXIT_KM) return false;
  }
  return obstacleContains(obstacle, x, y);
}

/** Index of a ring the path breaks its crossing rule for, or -1 when it stays clear. */
function blockingRing(path: readonly LngLat[], rules: Uint8Array): number {
  let west = Infinity;
  let east = -Infinity;
  let south = Infinity;
  let north = -Infinity;
  for (const [longitude, latitude] of path) {
    west = Math.min(west, longitude);
    east = Math.max(east, longitude);
    south = Math.min(south, latitude);
    north = Math.max(north, latitude);
  }
  const start = path[0];
  const end = path[path.length - 1];
  const airspaceCrossings = new Int32Array(AVOIDED_AIRSPACE.length);
  for (let ringIndex = 0; ringIndex < RINGS.length; ringIndex++) {
    const ring = RINGS[ringIndex];
    const rule = rules[ringIndex];
    if (rule === CROSS_FREELY || ring.south > north || ring.north < south) continue;
    const allowed = rule === CROSS_ONCE_LEAVING || rule === CROSS_ONCE_ARRIVING ? 1 : 0;
    for (let turn = Math.ceil((west - ring.east) / 360); turn <= Math.floor((east - ring.west) / 360); turn++) {
      const shift = turn * 360;
      const exits = exitPoints(rule, start[0] - shift, start[1], end[0] - shift, end[1]);
      for (let index = 1; index < path.length; index++) {
        const ax = path[index - 1][0] - shift;
        const ay = path[index - 1][1];
        const bx = path[index][0] - shift;
        const by = path[index][1];
        if (Math.max(ax, bx) < ring.west || Math.min(ax, bx) > ring.east || Math.max(ay, by) < ring.south || Math.min(ay, by) > ring.north) continue;
        airspaceCrossings[ring.airspace] += crossingCount(ring, ax, ay, bx, by, exits, allowed - airspaceCrossings[ring.airspace]);
        if (airspaceCrossings[ring.airspace] > allowed || (exits.length > 0 && strandedInside(ring, bx, by, exits))) return ringIndex;
      }
    }
  }
  return -1;
}

/** flightArcPath with its bow as a parameter: positive bows to the left of travel, as a fraction of the leg's length on the map. */
function bowedArcPath(from: LngLat, to: LngLat, bow: number): LngLat[] {
  const path = greatCirclePath(from, to, distanceMeters(from, to) / ARC_SEGMENTS);
  const last = path[path.length - 1];
  const horizontalSpan = (last[0] - from[0]) / 360;
  const verticalSpan = mercatorY(to[1]) - mercatorY(from[1]);
  for (let index = 1; index < path.length - 1; index++) {
    const offset = bow * Math.sin((Math.PI * index) / (path.length - 1)) ** 2;
    const point = path[index];
    path[index] = [point[0] + verticalSpan * offset * 360, latitudeFromMercator(mercatorY(point[1]) - horizontalSpan * offset)];
  }
  return makeLongitudesContinuous(path, from[0]);
}

function unitVector(longitude: number, latitude: number): Vector {
  const cosine = Math.cos(latitude * DEGREES_TO_RADIANS);
  return [cosine * Math.cos(longitude * DEGREES_TO_RADIANS), cosine * Math.sin(longitude * DEGREES_TO_RADIANS), Math.sin(latitude * DEGREES_TO_RADIANS)];
}

/** Coordinates in which the leg runs along the equator from (0, 0) to (span, 0), left of travel being north. */
function greatCircleFrame(from: LngLat, to: LngLat): GreatCircleFrame | null {
  const first = unitVector(from[0], from[1]);
  const target = unitVector(to[0], to[1]);
  const poleX = first[1] * target[2] - first[2] * target[1];
  const poleY = first[2] * target[0] - first[0] * target[2];
  const poleZ = first[0] * target[1] - first[1] * target[0];
  const poleLength = Math.hypot(poleX, poleY, poleZ);
  if (poleLength < 1e-6) return null;
  const pole: Vector = [poleX / poleLength, poleY / poleLength, poleZ / poleLength];
  const second: Vector = [pole[1] * first[2] - pole[2] * first[1], pole[2] * first[0] - pole[0] * first[2], pole[0] * first[1] - pole[1] * first[0]];
  const spanDegrees = Math.atan2(poleLength, first[0] * target[0] + first[1] * target[1] + first[2] * target[2]) * RADIANS_TO_DEGREES;
  return { first, second, pole, spanDegrees };
}

function intoFrame(frame: GreatCircleFrame, longitude: number, latitude: number): [number, number] {
  const point = unitVector(longitude, latitude);
  const along = point[0] * frame.first[0] + point[1] * frame.first[1] + point[2] * frame.first[2];
  const across = point[0] * frame.second[0] + point[1] * frame.second[1] + point[2] * frame.second[2];
  const up = point[0] * frame.pole[0] + point[1] * frame.pole[1] + point[2] * frame.pole[2];
  return [Math.atan2(across, along) * RADIANS_TO_DEGREES, Math.asin(Math.max(-1, Math.min(1, up))) * RADIANS_TO_DEGREES];
}

function outOfFrame(frame: GreatCircleFrame, x: number, y: number): LngLat {
  const cosine = Math.cos(y * DEGREES_TO_RADIANS);
  const along = cosine * Math.cos(x * DEGREES_TO_RADIANS);
  const across = cosine * Math.sin(x * DEGREES_TO_RADIANS);
  const up = Math.sin(y * DEGREES_TO_RADIANS);
  const pointX = along * frame.first[0] + across * frame.second[0] + up * frame.pole[0];
  const pointY = along * frame.first[1] + across * frame.second[1] + up * frame.pole[1];
  const pointZ = along * frame.first[2] + across * frame.second[2] + up * frame.pole[2];
  return [Math.atan2(pointY, pointX) * RADIANS_TO_DEGREES, Math.atan2(pointZ, Math.hypot(pointX, pointY)) * RADIANS_TO_DEGREES];
}

/** The ring in the leg's frame, placed nearest the leg and grown by `marginKm`; null when it sits near the frame's poles,
 *  far off the leg. */
function ringInFrame(frame: GreatCircleFrame, ring: Obstacle, marginKm: number): Obstacle | null {
  const count = ring.xs.length;
  const xs = new Float64Array(count);
  const ys = new Float64Array(count);
  let previousX = 0;
  let west = Infinity;
  let east = -Infinity;
  for (let index = 0; index < count; index++) {
    const [x, y] = intoFrame(frame, ring.xs[index], ring.ys[index]);
    if (Math.abs(y) > 85) return null;
    previousX = index === 0 ? x : continuousLongitude(x, previousX);
    xs[index] = previousX;
    ys[index] = y;
    west = Math.min(west, previousX);
    east = Math.max(east, previousX);
  }
  if (east - west > 180) return null;
  const shift = 360 * Math.round(((west + east) / 2 - frame.spanDegrees / 2) / 360);
  const grownXs = new Float64Array(count);
  const grownYs = new Float64Array(count);
  for (let index = 0; index < count; index++) {
    const previous = (index + count - 1) % count;
    const next = (index + 1) % count;
    const [normalX, normalY, reach] = outwardMitre(xs, ys, previous, index, next, marginKm);
    grownXs[index] = xs[index] - shift + normalX * reach / Math.cos(ys[index] * DEGREES_TO_RADIANS);
    grownYs[index] = ys[index] + normalY * reach;
  }
  return obstacleFrom(grownXs, grownYs, ring.seams);
}

/** Unit outward bisector at vertex `index` of a counter-clockwise ring, and how far along it in degrees a vertex moves
 *  to sit `km` from both its edges (capped at three times `km` at sharp corners). */
function outwardMitre(xs: Float64Array, ys: Float64Array, previous: number, index: number, next: number, km: number): [number, number, number] {
  const scale = Math.cos(ys[index] * DEGREES_TO_RADIANS);
  const inX = (xs[index] - xs[previous]) * scale;
  const inY = ys[index] - ys[previous];
  const outX = (xs[next] - xs[index]) * scale;
  const outY = ys[next] - ys[index];
  const inLength = Math.hypot(inX, inY) || 1;
  const outLength = Math.hypot(outX, outY) || 1;
  const normalX = inY / inLength + outY / outLength;
  const normalY = -inX / inLength - outX / outLength;
  const normalLength = Math.hypot(normalX, normalY);
  if (normalLength < 1e-9) return [inY / inLength, -inX / inLength, km / KM_PER_DEGREE];
  return [normalX / normalLength, normalY / normalLength, (km / KM_PER_DEGREE) * Math.min(3, 2 / normalLength)];
}

/** Indices of the vertices a Douglas-Peucker pass at `toleranceKm` keeps, in ring order. */
function coarseOutline(obstacle: Obstacle, toleranceKm: number): number[] {
  const { xs, ys } = obstacle;
  const count = xs.length;
  const scale = Math.cos(((obstacle.south + obstacle.north) / 2) * DEGREES_TO_RADIANS);
  const tolerance = toleranceKm / KM_PER_DEGREE;
  const keep = new Uint8Array(count);
  let farthest = 0;
  for (let index = 1; index < count; index++) {
    if (Math.hypot((xs[index] - xs[0]) * scale, ys[index] - ys[0]) > Math.hypot((xs[farthest] - xs[0]) * scale, ys[farthest] - ys[0])) farthest = index;
  }
  keep[0] = 1;
  keep[farthest] = 1;
  const stack = [0, farthest, farthest, count];
  while (stack.length > 0) {
    const last = stack.pop() as number;
    const first = stack.pop() as number;
    const deltaX = (xs[last % count] - xs[first]) * scale;
    const deltaY = ys[last % count] - ys[first];
    const length = Math.hypot(deltaX, deltaY) || 1;
    let worst = -1;
    let worstDistance = tolerance;
    for (let index = first + 1; index < last; index++) {
      const distance = Math.abs((xs[index] - xs[first]) * scale * deltaY - (ys[index] - ys[first]) * deltaX) / length;
      if (distance > worstDistance) {
        worstDistance = distance;
        worst = index;
      }
    }
    if (worst < 0) continue;
    keep[worst] = 1;
    stack.push(first, worst, worst, last);
  }
  const outline: number[] = [];
  for (let index = 0; index < count; index++) if (keep[index]) outline.push(index);
  return outline;
}

/** Convex corners of the obstacles' outlines pushed outwards (dropping any that land inside an obstacle), each followed by
 *  the outline vertices either side of it: [x, y, previousX, previousY, nextX, nextY, ...]. A coarse outline's corners are
 *  pushed out by its tolerance too, so a path between them clears the ring's finer bends. */
function detourCorners(obstacles: readonly Obstacle[], outlineKm: number): number[] {
  const corners: number[] = [];
  for (const obstacle of obstacles) {
    const { xs, ys } = obstacle;
    const coarse = outlineKm >= COARSE_OUTLINE_MIN_KM;
    const outline = coarse ? coarseOutline(obstacle, outlineKm) : Array.from(xs, (_, index) => index);
    const clearanceKm = DETOUR_CLEARANCE_KM + (coarse ? outlineKm : 0);
    const count = outline.length;
    for (let step = 0; step < count; step++) {
      const index = outline[step];
      const previous = outline[(step + count - 1) % count];
      const next = outline[(step + 1) % count];
      const scale = Math.cos(ys[index] * DEGREES_TO_RADIANS);
      if ((xs[index] - xs[previous]) * scale * (ys[next] - ys[index]) - (ys[index] - ys[previous]) * (xs[next] - xs[index]) * scale <= 0) continue;
      const [normalX, normalY, reach] = outwardMitre(xs, ys, previous, index, next, clearanceKm);
      const x = xs[index] + normalX * reach / scale;
      const y = ys[index] + normalY * reach;
      if (!obstacles.some((other) => obstacleContains(other, x, y))) corners.push(x, y, xs[previous], ys[previous], xs[next], ys[next]);
    }
  }
  return corners;
}

/** Binary min-heap of candidate edges keyed by their A* estimate. */
class EdgeQueue {
  private readonly estimates: number[] = [];
  private readonly origins: number[] = [];
  private readonly targets: number[] = [];
  origin = 0;
  target = 0;

  push(estimate: number, origin: number, target: number): void {
    let index = this.estimates.length;
    this.estimates.push(estimate);
    this.origins.push(origin);
    this.targets.push(target);
    while (index > 0) {
      const parent = (index - 1) >> 1;
      if (this.estimates[parent] <= estimate) break;
      this.move(parent, index);
      index = parent;
    }
    this.place(index, estimate, origin, target);
  }

  /** Takes the cheapest edge into `origin` and `target`; false when empty. */
  pop(): boolean {
    const size = this.estimates.length;
    if (size === 0) return false;
    this.origin = this.origins[0];
    this.target = this.targets[0];
    const lastEstimate = this.estimates.pop() as number;
    const lastOrigin = this.origins.pop() as number;
    const lastTarget = this.targets.pop() as number;
    if (size === 1) return true;
    let index = 0;
    const half = (size - 1) >> 1;
    while (index < half) {
      let child = 2 * index + 1;
      if (child + 1 < size - 1 && this.estimates[child + 1] < this.estimates[child]) child++;
      if (this.estimates[child] >= lastEstimate) break;
      this.move(child, index);
      index = child;
    }
    this.place(index, lastEstimate, lastOrigin, lastTarget);
    return true;
  }

  private move(from: number, to: number): void {
    this.estimates[to] = this.estimates[from];
    this.origins[to] = this.origins[from];
    this.targets[to] = this.targets[from];
  }

  private place(index: number, estimate: number, origin: number, target: number): void {
    this.estimates[index] = estimate;
    this.origins[index] = origin;
    this.targets[index] = target;
  }
}

/** Shortest corner path from (0, 0) to (span, 0) around the obstacles, as flat [x, y, ...]; null when boxed in.
 *  Lazy A*: an edge's visibility is only checked once it is the cheapest way on. With `grazingOnly`, edges that cut
 *  into the ring at a corner are skipped: a shortest path only bends round a corner it touches. */
function shortestCornerPath(frame: GreatCircleFrame, obstacles: readonly Obstacle[], rules: readonly number[], airspaces: readonly number[], grazingOnly: boolean): number[] | null {
  const corners = detourCorners(obstacles, Math.min(COARSE_OUTLINE_MAX_KM, (frame.spanDegrees * KM_PER_DEGREE) / COARSE_OUTLINE_SHARE));
  obstacles.forEach((obstacle, index) => {
    const exits = exitPoints(rules[index], 0, 0, frame.spanDegrees, 0);
    for (let exit = 0; exit < exits.length; exit += 2) {
      const [x, y] = exitCorner(obstacle, exits[exit], exits[exit + 1]);
      corners.push(x, y, x, y, x, y);
    }
  });
  const count = 2 + corners.length / 6;
  const xs = new Float64Array(count);
  const ys = new Float64Array(count);
  xs[1] = frame.spanDegrees;
  for (let node = 2; node < count; node++) {
    xs[node] = corners[6 * (node - 2)];
    ys[node] = corners[6 * (node - 2) + 1];
  }
  const grazes = (node: number, towardX: number, towardY: number): boolean => {
    if (node < 2) return true;
    const base = 6 * (node - 2);
    const directionX = towardX - xs[node];
    const directionY = towardY - ys[node];
    const previousSide = directionX * (corners[base + 3] - ys[node]) - directionY * (corners[base + 2] - xs[node]);
    const nextSide = directionX * (corners[base + 5] - ys[node]) - directionY * (corners[base + 4] - xs[node]);
    return previousSide * nextSide >= 0;
  };
  const exits = rules.map((rule) => exitPoints(rule, 0, 0, frame.spanDegrees, 0));
  const airspaceCrossings = new Int32Array(AVOIDED_AIRSPACE.length);
  const visible = (origin: number, target: number): boolean => {
    const ax = xs[origin];
    const ay = ys[origin];
    const bx = xs[target];
    const by = ys[target];
    airspaceCrossings.fill(0);
    for (let index = 0; index < obstacles.length; index++) {
      const obstacle = obstacles[index];
      if (Math.max(ax, bx) < obstacle.west || Math.min(ax, bx) > obstacle.east || Math.max(ay, by) < obstacle.south || Math.min(ay, by) > obstacle.north) continue;
      const rule = rules[index];
      const airspace = airspaces[index];
      const allowed = (rule === CROSS_ONCE_LEAVING && origin === 0) || (rule === CROSS_ONCE_ARRIVING && target === 1) ? 1 : 0;
      airspaceCrossings[airspace] += crossingCount(obstacle, ax, ay, bx, by, exits[index], allowed - airspaceCrossings[airspace]);
      if (airspaceCrossings[airspace] > allowed) return false;
      if (exits[index].length > 0 && strandedInside(obstacle, (ax + bx) / 2, (ay + by) / 2, exits[index])) return false;
    }
    return true;
  };
  const costs = new Float64Array(count).fill(Infinity);
  const parents = new Int32Array(count).fill(-1);
  const closed = new Uint8Array(count);
  const queue = new EdgeQueue();
  const expand = (node: number): void => {
    closed[node] = 1;
    const x = xs[node];
    const y = ys[node];
    for (let target = 0; target < count; target++) {
      if (closed[target] || (grazingOnly && (!grazes(node, xs[target], ys[target]) || !grazes(target, x, y)))) continue;
      const cost = costs[node] + planeDistanceKm(x, y, xs[target], ys[target]);
      queue.push(cost + planeDistanceKm(xs[target], ys[target], frame.spanDegrees, 0), node, target);
    }
  };
  costs[0] = 0;
  expand(0);
  while (queue.pop()) {
    const { origin, target } = queue;
    if (closed[target] || !visible(origin, target)) continue;
    costs[target] = costs[origin] + planeDistanceKm(xs[origin], ys[origin], xs[target], ys[target]);
    parents[target] = origin;
    if (target === 1) break;
    expand(target);
  }
  if (parents[1] < 0) return null;
  const path: number[] = [];
  for (let node = 1; node >= 0; node = parents[node]) path.unshift(xs[node], ys[node]);
  return path;
}

/** Centripetal Catmull-Rom through the corners: smooth, and bulging away from the obstacles it wraps around. */
function smoothCurve(corners: readonly number[], sampleSpacing: number): number[] {
  const count = corners.length / 2;
  const x = (index: number): number => (index < 0 ? 2 * corners[0] - corners[2] : index >= count ? 2 * corners[2 * count - 2] - corners[2 * count - 4] : corners[2 * index]);
  const y = (index: number): number => (index < 0 ? 2 * corners[1] - corners[3] : index >= count ? 2 * corners[2 * count - 1] - corners[2 * count - 3] : corners[2 * index + 1]);
  const curve = [corners[0], corners[1]];
  for (let segment = 0; segment < count - 1; segment++) {
    const px = [x(segment - 1), x(segment), x(segment + 1), x(segment + 2)];
    const py = [y(segment - 1), y(segment), y(segment + 1), y(segment + 2)];
    const knots = [0, 0, 0, 0];
    for (let index = 1; index < 4; index++) {
      knots[index] = knots[index - 1] + Math.max(1e-9, Math.sqrt(Math.hypot(px[index] - px[index - 1], py[index] - py[index - 1])));
    }
    const samples = Math.max(2, Math.ceil(Math.hypot(px[2] - px[1], py[2] - py[1]) / sampleSpacing));
    const blend = (values: number[], t: number): number => {
      const a1 = ((knots[1] - t) * values[0] + (t - knots[0]) * values[1]) / (knots[1] - knots[0]);
      const a2 = ((knots[2] - t) * values[1] + (t - knots[1]) * values[2]) / (knots[2] - knots[1]);
      const a3 = ((knots[3] - t) * values[2] + (t - knots[2]) * values[3]) / (knots[3] - knots[2]);
      const b1 = ((knots[2] - t) * a1 + (t - knots[0]) * a2) / (knots[2] - knots[0]);
      const b2 = ((knots[3] - t) * a2 + (t - knots[1]) * a3) / (knots[3] - knots[1]);
      return ((knots[2] - t) * b1 + (t - knots[1]) * b2) / (knots[2] - knots[1]);
    };
    for (let sample = 1; sample < samples; sample++) {
      const t = knots[1] + ((knots[2] - knots[1]) * sample) / samples;
      curve.push(blend(px, t), blend(py, t));
    }
    curve.push(px[2], py[2]);
  }
  return curve;
}

/** The corner path with each corner rounded off by a quadratic curve over the nearest quarter of its sides. */
function roundedCorners(corners: readonly number[], sampleSpacing: number): number[] {
  const count = corners.length / 2;
  const curve = [corners[0], corners[1]];
  const lineTo = (x: number, y: number): void => {
    const startX = curve[curve.length - 2];
    const startY = curve[curve.length - 1];
    const samples = Math.max(1, Math.ceil(Math.hypot(x - startX, y - startY) / sampleSpacing));
    for (let sample = 1; sample <= samples; sample++) curve.push(startX + ((x - startX) * sample) / samples, startY + ((y - startY) * sample) / samples);
  };
  for (let index = 1; index < count - 1; index++) {
    const cornerX = corners[2 * index];
    const cornerY = corners[2 * index + 1];
    const enterX = cornerX + (corners[2 * index - 2] - cornerX) * 0.25;
    const enterY = cornerY + (corners[2 * index - 1] - cornerY) * 0.25;
    const leaveX = cornerX + (corners[2 * index + 2] - cornerX) * 0.25;
    const leaveY = cornerY + (corners[2 * index + 3] - cornerY) * 0.25;
    lineTo(enterX, enterY);
    const samples = Math.max(2, Math.ceil((Math.hypot(cornerX - enterX, cornerY - enterY) + Math.hypot(leaveX - cornerX, leaveY - cornerY)) / sampleSpacing));
    for (let sample = 1; sample <= samples; sample++) {
      const t = sample / samples;
      const u = 1 - t;
      curve.push(u * u * enterX + 2 * u * t * cornerX + t * t * leaveX, u * u * enterY + 2 * u * t * cornerY + t * t * leaveY);
    }
  }
  lineTo(corners[2 * count - 2], corners[2 * count - 1]);
  return curve;
}

function straightCorners(corners: readonly number[], sampleSpacing: number): number[] {
  const curve = [corners[0], corners[1]];
  for (let index = 2; index < corners.length; index += 2) {
    const startX = corners[index - 2];
    const startY = corners[index - 1];
    const samples = Math.max(1, Math.ceil(Math.hypot(corners[index] - startX, corners[index + 1] - startY) / sampleSpacing));
    for (let sample = 1; sample <= samples; sample++) {
      curve.push(startX + ((corners[index] - startX) * sample) / samples, startY + ((corners[index + 1] - startY) * sample) / samples);
    }
  }
  return curve;
}

function curveToPath(frame: GreatCircleFrame, curve: readonly number[], from: LngLat, to: LngLat): LngLat[] {
  const count = curve.length / 2;
  const path = new Array<LngLat>(count);
  path[0] = [from[0], from[1]];
  for (let index = 1; index < count; index++) path[index] = outOfFrame(frame, curve[2 * index], curve[2 * index + 1]);
  makeLongitudesContinuous(path, from[0]);
  path[count - 1] = [continuousLongitude(to[0], path[count - 2][0]), to[1]];
  return path;
}

const SMOOTHINGS = [smoothCurve, roundedCorners, straightCorners];

/** A ring the leg may not enter is grown by FRAME_MARGIN_KM for routing: the margin covers edges that are straight in the
 *  frame but bend a little in longitude and latitude, where the finished path is checked. A ring the leg starts or ends
 *  in keeps its shape, so its crossings are counted as the check counts them. */
function frameMarginKm(rule: number): number {
  return rule === 0 ? FRAME_MARGIN_KM : 0;
}

/** A smoothed shortest way round the rings in `blockers` (and any others it then runs into); null when there is none. */
function detourPath(from: LngLat, to: LngLat, rules: Uint8Array, blockers: Set<number>): LngLat[] | null {
  const frame = greatCircleFrame(from, to);
  if (!frame) return null;
  const sampleSpacing = frame.spanDegrees / ARC_SEGMENTS;
  const framed = new Map<number, Obstacle | null>();
  // Every ring near the leg goes in from the start: finding them one blocked try at a time takes too many rounds.
  const corridor = frame.spanDegrees > WORLDWIDE_DETOUR_DEGREES ? Infinity : Math.max(5, frame.spanDegrees * DETOUR_CORRIDOR);
  RINGS.forEach((ring, ringIndex) => {
    if (rules[ringIndex] === CROSS_FREELY || blockers.has(ringIndex)) return;
    const obstacle = ringInFrame(frame, ring, frameMarginKm(rules[ringIndex]));
    framed.set(ringIndex, obstacle);
    if (obstacle && obstacle.east > -corridor && obstacle.west < frame.spanDegrees + corridor && obstacle.north > -corridor && obstacle.south < corridor) {
      blockers.add(ringIndex);
    }
  });
  let fallback: LngLat[] | null = null;
  for (let round = 0; round < MAXIMUM_DETOUR_ROUNDS; round++) {
    const obstacles: Obstacle[] = [];
    const obstacleRules: number[] = [];
    const obstacleAirspaces: number[] = [];
    for (const ringIndex of blockers) {
      if (!framed.has(ringIndex)) framed.set(ringIndex, ringInFrame(frame, RINGS[ringIndex], frameMarginKm(rules[ringIndex])));
      const obstacle = framed.get(ringIndex);
      if (!obstacle) continue;
      obstacles.push(obstacle);
      obstacleRules.push(rules[ringIndex]);
      obstacleAirspaces.push(RINGS[ringIndex].airspace);
    }
    const corners = shortestCornerPath(frame, obstacles, obstacleRules, obstacleAirspaces, true)
      ?? shortestCornerPath(frame, obstacles, obstacleRules, obstacleAirspaces, false);
    if (!corners) return fallback;
    let blockedElsewhere = false;
    for (const smoothing of SMOOTHINGS) {
      const curve = smoothing(corners, sampleSpacing);
      const path = curveToPath(frame, curve, from, to);
      const blocker = blockingRing(path, rules);
      if (blocker < 0) return path;
      fallback = path;
      if (!blockers.has(blocker)) {
        // The way round left the corridor: take in every ring along it, not just the one it hit.
        blockers.add(blocker);
        let west = Infinity;
        let east = -Infinity;
        let south = Infinity;
        let north = -Infinity;
        for (let index = 0; index < curve.length; index += 2) {
          west = Math.min(west, curve[index]);
          east = Math.max(east, curve[index]);
          south = Math.min(south, curve[index + 1]);
          north = Math.max(north, curve[index + 1]);
        }
        framed.forEach((obstacle, ringIndex) => {
          if (obstacle && obstacle.east > west - DETOUR_MARGIN_DEGREES && obstacle.west < east + DETOUR_MARGIN_DEGREES
            && obstacle.north > south - DETOUR_MARGIN_DEGREES && obstacle.south < north + DETOUR_MARGIN_DEGREES) blockers.add(ringIndex);
        });
        blockedElsewhere = true;
        break;
      }
    }
    if (!blockedElsewhere) return fallback;
  }
  return fallback;
}

function pathMeters(path: readonly LngLat[]): number {
  let total = 0;
  for (let index = 1; index < path.length; index++) total += distanceMeters(path[index - 1], path[index]);
  return total;
}

/** Synchronous, deterministic. Curved flight path from `from` to `to` (both endpoints exact), densified,
 *  antimeridian-continuous like other paths, that does not cross avoided airspace.
 *  Keeps flightArcPath's arc when that is clear; otherwise bows the other way, flatter or further, unless that is much
 *  longer than a smoothed shortest way round. A leg starting or ending in an avoided country leaves or enters it once,
 *  anywhere; one starting or ending just outside its border leaves that border's buffer close to the endpoint. */
export function flightPath(from: LngLat, to: LngLat): LngLat[] {
  const arc = flightArcPath(from, to);
  const rules = crossingRules(from, to);
  let blocker = blockingRing(arc, rules);
  if (blocker < 0) return arc;
  const blockers = new Set([blocker]);
  const directMeters = distanceMeters(from, to);
  let detour: LngLat[] | null | undefined;
  let detourMeters = Infinity;
  for (const bow of FALLBACK_BOWS) {
    const candidate = bowedArcPath(from, to, bow);
    blocker = blockingRing(candidate, rules);
    if (blocker >= 0) {
      blockers.add(blocker);
      continue;
    }
    const meters = pathMeters(candidate);
    if (meters <= directMeters * BOW_LENGTH_ALLOWANCE) return candidate;
    if (detour === undefined) {
      detour = detourPath(from, to, rules, blockers);
      detourMeters = detour ? pathMeters(detour) : Infinity;
    }
    if (meters <= detourMeters * BOW_LENGTH_ALLOWANCE) return candidate;
  }
  if (detour === undefined) detour = detourPath(from, to, rules, blockers);
  return detour ?? arc;
}

/** Synchronous, deterministic. Smooth curve through `waypoints` (the stops with the user's via points between them) as seen
 *  on the Mercator map: centripetal Catmull-Rom, densified, antimeridian-continuous, both endpoints exact. Goes where the
 *  user put it, through avoided airspace too. */
export function flightPathThrough(waypoints: readonly LngLat[]): LngLat[] {
  const corners = new Array<number>(waypoints.length * 2);
  let longitude = waypoints[0][0];
  let planeLength = 0;
  for (let index = 0; index < waypoints.length; index++) {
    longitude = continuousLongitude(waypoints[index][0], longitude);
    corners[2 * index] = longitude / 360;
    corners[2 * index + 1] = mercatorY(waypoints[index][1]);
    if (index > 0) planeLength += Math.hypot(corners[2 * index] - corners[2 * index - 2], corners[2 * index + 1] - corners[2 * index - 1]);
  }
  const curve = smoothCurve(corners, planeLength / ARC_SEGMENTS);
  const count = curve.length / 2;
  const path = new Array<LngLat>(count);
  path[0] = [waypoints[0][0], waypoints[0][1]];
  for (let index = 1; index < count - 1; index++) path[index] = [curve[2 * index] * 360, latitudeFromMercator(curve[2 * index + 1])];
  path[count - 1] = [longitude, waypoints[waypoints.length - 1][1]];
  return path;
}
