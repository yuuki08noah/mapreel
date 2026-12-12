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
const DETOUR_CLEARANCE_KM = 12;
const MAXIMUM_DETOUR_ROUNDS = 4;

type Vector = [number, number, number];

/** A closed polygon in some lng/lat-like plane; vertices counter-clockwise. */
interface Obstacle {
  xs: Float64Array;
  ys: Float64Array;
  west: number;
  east: number;
  south: number;
  north: number;
}

/** How a leg may cross each ring, from crossingRules; 0 is never, CROSS_FREELY when both endpoints lie inside it. */
const CROSS_FREELY = 1;
/** The leg starts (ends) in the country itself: it leaves (enters) the ring exactly once, anywhere. */
const CROSS_ONCE_LEAVING = 2;
const CROSS_ONCE_ARRIVING = 3;
/** The leg starts (ends, or both) in the buffer around the country: it may only cross the ring near those endpoints. */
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

function obstacleFrom(xs: Float64Array, ys: Float64Array): Obstacle {
  let west = Infinity;
  let east = -Infinity;
  let south = Infinity;
  let north = -Infinity;
  for (let index = 0; index < xs.length; index++) {
    west = Math.min(west, xs[index]);
    east = Math.max(east, xs[index]);
    south = Math.min(south, ys[index]);
    north = Math.max(north, ys[index]);
  }
  return { xs, ys, west, east, south, north };
}

const RINGS: readonly Obstacle[] = AVOIDED_AIRSPACE.flatMap((airspace) =>
  airspace.rings.map((flat) => {
    const xs = new Float64Array(flat.length / 2);
    const ys = new Float64Array(flat.length / 2);
    for (let index = 0; index < xs.length; index++) {
      xs[index] = flat[2 * index];
      ys[index] = flat[2 * index + 1];
    }
    return obstacleFrom(xs, ys);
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
  const { xs, ys } = obstacle;
  let inside = false;
  for (let index = 0, previous = xs.length - 1; index < xs.length; previous = index++) {
    if (ys[index] > y !== ys[previous] > y && x < xs[index] + ((y - ys[index]) * (xs[previous] - xs[index])) / (ys[previous] - ys[index])) {
      inside = !inside;
    }
  }
  return inside;
}

function nearestOnBoundary(obstacle: Obstacle, x: number, y: number): { x: number; y: number; km: number } {
  const { xs, ys } = obstacle;
  const scale = Math.cos(y * DEGREES_TO_RADIANS);
  const nearest = { x, y, km: Infinity };
  for (let index = 0, previous = xs.length - 1; index < xs.length; previous = index++) {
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

/** How often segment a→b crosses the obstacle's boundary, leaving out crossings within BUFFER_EXIT_KM of an exit ([x, y, ...]). */
function crossingCount(obstacle: Obstacle, ax: number, ay: number, bx: number, by: number, exits: readonly number[]): number {
  const { xs, ys } = obstacle;
  const minimumX = Math.min(ax, bx);
  const maximumX = Math.max(ax, bx);
  const minimumY = Math.min(ay, by);
  const maximumY = Math.max(ay, by);
  const segmentX = bx - ax;
  const segmentY = by - ay;
  let count = 0;
  for (let index = 0, previous = xs.length - 1; index < xs.length; previous = index++) {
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
    if (!nearExit) count++;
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
  for (let ringIndex = 0; ringIndex < RINGS.length; ringIndex++) {
    const ring = RINGS[ringIndex];
    const fromX = from[0] - ringShift(ring, from[0]);
    const toX = to[0] - ringShift(ring, to[0]);
    const fromInside = obstacleContains(ring, fromX, from[1]);
    const toInside = obstacleContains(ring, toX, to[1]);
    if (!fromInside && !toInside) continue;
    const fromInCountry = fromInside && nearestOnBoundary(ring, fromX, from[1]).km >= COUNTRY_DEPTH_KM;
    const toInCountry = toInside && nearestOnBoundary(ring, toX, to[1]).km >= COUNTRY_DEPTH_KM;
    if (fromInside && toInside) rules[ringIndex] = fromInCountry || toInCountry ? CROSS_FREELY : CROSS_NEAR_EITHER;
    else if (fromInside) rules[ringIndex] = fromInCountry ? CROSS_ONCE_LEAVING : CROSS_NEAR_START;
    else rules[ringIndex] = toInCountry ? CROSS_ONCE_ARRIVING : CROSS_NEAR_END;
  }
  return rules;
}

/** Whether (x, y) lies inside the obstacle and farther than BUFFER_EXIT_KM from every exit. A leg between two points in
 *  a country's buffer can run through the country without crossing the ring at all; this catches that. */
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
  for (let ringIndex = 0; ringIndex < RINGS.length; ringIndex++) {
    const ring = RINGS[ringIndex];
    const rule = rules[ringIndex];
    if (rule === CROSS_FREELY || ring.south > north || ring.north < south) continue;
    const allowed = rule === CROSS_ONCE_LEAVING || rule === CROSS_ONCE_ARRIVING ? 1 : 0;
    let crossings = 0;
    for (let turn = Math.ceil((west - ring.east) / 360); turn <= Math.floor((east - ring.west) / 360); turn++) {
      const shift = turn * 360;
      const exits = exitPoints(rule, start[0] - shift, start[1], end[0] - shift, end[1]);
      for (let index = 1; index < path.length; index++) {
        const ax = path[index - 1][0] - shift;
        const ay = path[index - 1][1];
        const bx = path[index][0] - shift;
        const by = path[index][1];
        if (Math.max(ax, bx) < ring.west || Math.min(ax, bx) > ring.east || Math.max(ay, by) < ring.south || Math.min(ay, by) > ring.north) continue;
        crossings += crossingCount(ring, ax, ay, bx, by, exits);
        if (crossings > allowed || (rule === CROSS_NEAR_EITHER && strandedInside(ring, bx, by, exits))) return ringIndex;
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

/** The ring in the leg's frame, placed nearest the leg; null when it sits near the frame's poles, far off the leg. */
function ringInFrame(frame: GreatCircleFrame, ring: Obstacle): Obstacle | null {
  const count = ring.xs.length;
  const xs = new Float64Array(count);
  const ys = new Float64Array(count);
  let previousX = 0;
  for (let index = 0; index < count; index++) {
    const [x, y] = intoFrame(frame, ring.xs[index], ring.ys[index]);
    if (Math.abs(y) > 75) return null;
    previousX = index === 0 ? x : continuousLongitude(x, previousX);
    xs[index] = previousX;
    ys[index] = y;
  }
  const obstacle = obstacleFrom(xs, ys);
  if (obstacle.east - obstacle.west > 180) return null;
  const shift = ringShift(obstacle, frame.spanDegrees / 2);
  if (shift !== 0) {
    for (let index = 0; index < count; index++) xs[index] -= shift;
    obstacle.west -= shift;
    obstacle.east -= shift;
  }
  return obstacle;
}

/** Convex corners of the obstacles pushed DETOUR_CLEARANCE_KM outwards (dropping any that land inside an obstacle),
 *  each followed by the ring vertices either side of it: [x, y, previousX, previousY, nextX, nextY, ...]. */
function detourCorners(obstacles: readonly Obstacle[]): number[] {
  const corners: number[] = [];
  for (const obstacle of obstacles) {
    const { xs, ys } = obstacle;
    const count = xs.length;
    for (let index = 0; index < count; index++) {
      const previous = (index + count - 1) % count;
      const next = (index + 1) % count;
      const scale = Math.cos(ys[index] * DEGREES_TO_RADIANS);
      const inX = (xs[index] - xs[previous]) * scale;
      const inY = ys[index] - ys[previous];
      const outX = (xs[next] - xs[index]) * scale;
      const outY = ys[next] - ys[index];
      if (inX * outY - inY * outX <= 0) continue;
      const inLength = Math.hypot(inX, inY);
      const outLength = Math.hypot(outX, outY);
      const normalX = inY / inLength + outY / outLength;
      const normalY = -inX / inLength - outX / outLength;
      const normalLength = Math.hypot(normalX, normalY);
      const reach = (DETOUR_CLEARANCE_KM / KM_PER_DEGREE) * Math.min(3, 2 / normalLength);
      const x = xs[index] + (normalX / normalLength) * reach / scale;
      const y = ys[index] + (normalY / normalLength) * reach;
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
function shortestCornerPath(frame: GreatCircleFrame, obstacles: readonly Obstacle[], rules: readonly number[], grazingOnly: boolean): number[] | null {
  const corners = detourCorners(obstacles);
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
  const visible = (origin: number, target: number): boolean => {
    const ax = xs[origin];
    const ay = ys[origin];
    const bx = xs[target];
    const by = ys[target];
    for (let index = 0; index < obstacles.length; index++) {
      const obstacle = obstacles[index];
      if (Math.max(ax, bx) < obstacle.west || Math.min(ax, bx) > obstacle.east || Math.max(ay, by) < obstacle.south || Math.min(ay, by) > obstacle.north) continue;
      const rule = rules[index];
      const allowed = (rule === CROSS_ONCE_LEAVING && origin === 0) || (rule === CROSS_ONCE_ARRIVING && target === 1) ? 1 : 0;
      if (crossingCount(obstacle, ax, ay, bx, by, exits[index]) > allowed) return false;
      if (rule === CROSS_NEAR_EITHER && strandedInside(obstacle, (ax + bx) / 2, (ay + by) / 2, exits[index])) return false;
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

/** A smoothed shortest way round the rings in `blockers` (and any others it then runs into); null when there is none. */
function detourPath(from: LngLat, to: LngLat, rules: Uint8Array, blockers: Set<number>): LngLat[] | null {
  const frame = greatCircleFrame(from, to);
  if (!frame) return null;
  const sampleSpacing = frame.spanDegrees / ARC_SEGMENTS;
  const framed = new Map<number, Obstacle | null>();
  let fallback: LngLat[] | null = null;
  for (let round = 0; round < MAXIMUM_DETOUR_ROUNDS; round++) {
    const obstacles: Obstacle[] = [];
    const obstacleRules: number[] = [];
    for (const ringIndex of blockers) {
      if (!framed.has(ringIndex)) framed.set(ringIndex, ringInFrame(frame, RINGS[ringIndex]));
      const obstacle = framed.get(ringIndex);
      if (!obstacle) continue;
      obstacles.push(obstacle);
      obstacleRules.push(rules[ringIndex]);
    }
    const corners = shortestCornerPath(frame, obstacles, obstacleRules, true) ?? shortestCornerPath(frame, obstacles, obstacleRules, false);
    if (!corners) return fallback;
    let blockedElsewhere = false;
    for (const smoothing of SMOOTHINGS) {
      const path = curveToPath(frame, smoothing(corners, sampleSpacing), from, to);
      const blocker = blockingRing(path, rules);
      if (blocker < 0) return path;
      fallback = path;
      if (!blockers.has(blocker)) {
        blockers.add(blocker);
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
 *  longer than a smoothed shortest way round. A leg starting or ending in an avoided country may cross that country. */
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
