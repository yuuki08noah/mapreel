import { distanceMeters, latitudeFromMercator, longitudeFromMercator, mercatorX, mercatorY, normalizeLongitude, unwrapLongitude } from '../../core/geo';
import type { LngLat } from '../../core/types';

/** The two MapScene calls the stage tools need. Points are pixels of the scene's own container, before the stage scales it. */
export interface MapProjector {
  project(lngLat: [number, number]): [number, number];
  unproject(point: [number, number]): [number, number];
}

const MAX_LATITUDE = 85;
/** A position counts as "on the map" when its coordinate projects back to within this many pixels of it. */
const ROUND_TRIP_PIXELS = 0.75;
/** A coordinate counts as visible when its position unprojects to within this many degrees of it. */
const ROUND_TRIP_DEGREES = 0.5;
/** Spacing of the points laid along a drawn segment: short enough that the map line and the vehicle's path through
 *  the same points cannot drift apart, however the two interpolate in between. */
const PATH_STEP_PIXELS = 10;
const MAX_PATH_STEPS = 400;
const HIDDEN_PATH_STEP_METERS = 50_000;

/** Longitude at the middle of a `width` × `height` container: the world copy that positions are measured in. */
export function centerLongitude(map: MapProjector, width: number, height: number): number {
  const longitude = map.unproject([width / 2, height / 2])[0];
  return Number.isFinite(longitude) ? longitude : 0;
}

/** Coordinate under a container position, or null where there is no map (the space around the globe, beyond the poles). */
export function coordinateAt(map: MapProjector, x: number, y: number): LngLat | null {
  const [longitude, latitude] = map.unproject([x, y]);
  if (!Number.isFinite(longitude) || !Number.isFinite(latitude) || Math.abs(latitude) > MAX_LATITUDE) return null;
  // Off the globe the map answers with a point on its edge, which projects somewhere else.
  const back = map.project([longitude, latitude]);
  if (Math.abs(back[0] - x) > ROUND_TRIP_PIXELS || Math.abs(back[1] - y) > ROUND_TRIP_PIXELS) return null;
  return [normalizeLongitude(longitude), latitude];
}

/** Container position of a coordinate, in the copy of the world nearest `centerLongitude`. May lie outside the container. */
export function containerPoint(map: MapProjector, lngLat: LngLat, centerLongitude: number): [number, number] {
  return map.project([unwrapLongitude(lngLat[0], centerLongitude), lngLat[1]]);
}

/** Like `containerPoint`, but null for a coordinate on the far side of the globe, which the map still gives a position. */
export function visiblePoint(map: MapProjector, lngLat: LngLat, centerLongitude: number): [number, number] | null {
  const point = containerPoint(map, lngLat, centerLongitude);
  if (!Number.isFinite(point[0]) || !Number.isFinite(point[1])) return null;
  const back = map.unproject(point);
  if (Math.abs(normalizeLongitude(back[0] - lngLat[0])) > ROUND_TRIP_DEGREES || Math.abs(back[1] - lngLat[1]) > ROUND_TRIP_DEGREES) return null;
  return point;
}

/**
 * Appends the coordinates strictly between `from` and `to` along the line the user sees between them: straight on
 * screen, whatever the projection. When either end is out of view the line runs straight on the flat map instead.
 */
export function pathBetween(map: MapProjector, from: LngLat, to: LngLat, centerLongitude: number, path: LngLat[]): void {
  const start = visiblePoint(map, from, centerLongitude);
  const end = visiblePoint(map, to, centerLongitude);
  const mark = path.length;
  if (start && end) {
    const steps = Math.min(MAX_PATH_STEPS, Math.ceil(Math.hypot(end[0] - start[0], end[1] - start[1]) / PATH_STEP_PIXELS));
    let onMap = true;
    for (let step = 1; onMap && step < steps; step++) {
      const fraction = step / steps;
      const coordinate = coordinateAt(map, start[0] + (end[0] - start[0]) * fraction, start[1] + (end[1] - start[1]) * fraction);
      if (coordinate) path.push(coordinate);
      else onMap = false;
    }
    if (onMap) return;
    path.length = mark;
  }
  const startX = mercatorX(from[0]);
  const endX = mercatorX(unwrapLongitude(to[0], from[0]));
  const startY = mercatorY(from[1]);
  const endY = mercatorY(to[1]);
  const steps = Math.min(MAX_PATH_STEPS, Math.ceil(distanceMeters(from, to) / HIDDEN_PATH_STEP_METERS));
  for (let step = 1; step < steps; step++) {
    const fraction = step / steps;
    path.push([longitudeFromMercator(startX + (endX - startX) * fraction), latitudeFromMercator(startY + (endY - startY) * fraction)]);
  }
}

/** Squared distance from (x, y) to the segment between (fromX, fromY) and (toX, toY). */
export function segmentDistanceSquared(x: number, y: number, fromX: number, fromY: number, toX: number, toY: number): number {
  const deltaX = toX - fromX;
  const deltaY = toY - fromY;
  const lengthSquared = deltaX * deltaX + deltaY * deltaY;
  const along = lengthSquared > 0 ? Math.min(1, Math.max(0, ((x - fromX) * deltaX + (y - fromY) * deltaY) / lengthSquared)) : 0;
  return (x - fromX - along * deltaX) ** 2 + (y - fromY - along * deltaY) ** 2;
}

/** Index of the path that passes nearest a container position, if one passes within `tolerance` pixels; -1 otherwise. */
export function pathNear(map: MapProjector, paths: readonly (readonly LngLat[])[], x: number, y: number, tolerance: number, centerLongitude: number): number {
  let nearest = -1;
  let nearestDistance = tolerance * tolerance;
  for (let pathIndex = 0; pathIndex < paths.length; pathIndex++) {
    let previous: [number, number] | null = null;
    for (const coordinate of paths[pathIndex]) {
      const point = containerPoint(map, coordinate, centerLongitude);
      if (previous) {
        const distance = segmentDistanceSquared(x, y, previous[0], previous[1], point[0], point[1]);
        if (distance <= nearestDistance) {
          nearestDistance = distance;
          nearest = pathIndex;
        }
      }
      previous = point;
    }
  }
  return nearest;
}

/** Index in `path` of the point nearest each of `points`, each searched from the one before it on: where a route
 *  through via points meets each of them, in travel order. */
export function nearestIndicesInOrder(path: readonly LngLat[], points: readonly LngLat[]): number[] {
  const indices: number[] = [];
  let start = 0;
  for (const point of points) {
    const shrink = Math.cos((point[1] * Math.PI) / 180);
    let nearest = start;
    let nearestDistance = Infinity;
    for (let index = start; index < path.length; index++) {
      const deltaX = normalizeLongitude(path[index][0] - point[0]) * shrink;
      const deltaY = path[index][1] - point[1];
      const distance = deltaX * deltaX + deltaY * deltaY;
      if (distance < nearestDistance) {
        nearestDistance = distance;
        nearest = index;
      }
    }
    indices.push(nearest);
    start = nearest;
  }
  return indices;
}

/** Douglas-Peucker on a flat [x0, y0, x1, y1, ...] stroke: drops the samples that stray less than `tolerance` from the
 *  line through the ones that stay, which is what takes the hand tremor out of a freehand line. */
export function simplifyStroke(stroke: number[], tolerance: number): number[] {
  const count = stroke.length >> 1;
  if (count <= 2) return stroke;
  const kept = new Uint8Array(count);
  kept[0] = 1;
  kept[count - 1] = 1;
  const toleranceSquared = tolerance * tolerance;
  const ranges = [0, count - 1];
  while (ranges.length > 0) {
    const last = ranges.pop() as number;
    const first = ranges.pop() as number;
    const startX = stroke[first * 2];
    const startY = stroke[first * 2 + 1];
    const deltaX = stroke[last * 2] - startX;
    const deltaY = stroke[last * 2 + 1] - startY;
    const lengthSquared = deltaX * deltaX + deltaY * deltaY;
    let farthest = -1;
    let farthestDistance = toleranceSquared;
    for (let index = first + 1; index < last; index++) {
      const offsetX = stroke[index * 2] - startX;
      const offsetY = stroke[index * 2 + 1] - startY;
      const along = lengthSquared > 0 ? Math.min(1, Math.max(0, (offsetX * deltaX + offsetY * deltaY) / lengthSquared)) : 0;
      const distance = (offsetX - along * deltaX) ** 2 + (offsetY - along * deltaY) ** 2;
      if (distance > farthestDistance) {
        farthestDistance = distance;
        farthest = index;
      }
    }
    if (farthest < 0) continue;
    kept[farthest] = 1;
    ranges.push(first, farthest, farthest, last);
  }
  const simplified: number[] = [];
  for (let index = 0; index < count; index++) if (kept[index]) simplified.push(stroke[index * 2], stroke[index * 2 + 1]);
  return simplified;
}

/** Chaikin corner cutting on a flat [x0, y0, x1, y1, ...] stroke: each pass replaces every corner with two points a
 *  quarter of the way along its sides, so a simplified stroke reads as a curve again when the map is zoomed in.
 *  The two ends stay where they are. */
export function smoothStroke(stroke: number[], passes: number): number[] {
  let current = stroke;
  for (let pass = 0; pass < passes && current.length > 4; pass++) {
    const last = current.length - 2;
    const next = [current[0], current[1]];
    for (let index = 0; index < last; index += 2) {
      const fromX = current[index];
      const fromY = current[index + 1];
      const toX = current[index + 2];
      const toY = current[index + 3];
      if (index > 0) next.push(fromX * 0.75 + toX * 0.25, fromY * 0.75 + toY * 0.25);
      if (index + 2 < last) next.push(fromX * 0.25 + toX * 0.75, fromY * 0.25 + toY * 0.75);
    }
    next.push(current[last], current[last + 1]);
    current = next;
  }
  return current;
}
