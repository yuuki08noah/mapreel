import type { LngLat } from '../core/types';

const EARTH_RADIUS_METERS = 6371008.8;
const DEGREES_TO_RADIANS = Math.PI / 180;

/** A leg's path prepared for progressive drawing. */
export interface LegPath {
  /** Vertices with longitudes unwrapped so neighbours never differ by more than 180 degrees. */
  coordinates: LngLat[];
  /** cumulative[i] = meters travelled from vertex 0 to vertex i. */
  cumulative: Float64Array;
  /** Total meters. */
  length: number;
}

export function haversineMeters(from: LngLat, to: LngLat): number {
  const fromLatitude = from[1] * DEGREES_TO_RADIANS;
  const toLatitude = to[1] * DEGREES_TO_RADIANS;
  const halfLatitude = (toLatitude - fromLatitude) / 2;
  const halfLongitude = ((to[0] - from[0]) * DEGREES_TO_RADIANS) / 2;
  const sinLatitude = Math.sin(halfLatitude);
  const sinLongitude = Math.sin(halfLongitude);
  const chord = sinLatitude * sinLatitude + Math.cos(fromLatitude) * Math.cos(toLatitude) * sinLongitude * sinLongitude;
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(chord)));
}

/** Longitude equivalent to `longitude` that lies within 180 degrees of `reference`. */
export function unwrapLongitude(longitude: number, reference: number): number {
  const delta = longitude - reference;
  if (delta > 180) return longitude - 360 * Math.ceil((delta - 180) / 360);
  if (delta < -180) return longitude + 360 * Math.ceil((-delta - 180) / 360);
  return longitude;
}

/**
 * Prepares a path for slicing. The input array is reused as-is when it needs no unwrapping,
 * so routed geometries are never copied.
 */
export function buildLegPath(geometry: readonly LngLat[]): LegPath {
  const count = geometry.length;
  let coordinates = geometry as LngLat[];
  for (let index = 1; index < count; index++) {
    if (Math.abs(geometry[index][0] - geometry[index - 1][0]) > 180) {
      coordinates = new Array<LngLat>(count);
      coordinates[0] = geometry[0];
      for (let copyIndex = 1; copyIndex < count; copyIndex++) {
        const point = geometry[copyIndex];
        coordinates[copyIndex] = [unwrapLongitude(point[0], coordinates[copyIndex - 1][0]), point[1]];
      }
      break;
    }
  }
  const cumulative = new Float64Array(count);
  for (let index = 1; index < count; index++) {
    cumulative[index] = cumulative[index - 1] + haversineMeters(coordinates[index - 1], coordinates[index]);
  }
  return { coordinates, cumulative, length: count > 0 ? cumulative[count - 1] : 0 };
}

/** Index of the last vertex at or before `distance` meters, clamped so a following vertex always exists. */
export function vertexIndexAt(path: LegPath, distance: number): number {
  const cumulative = path.cumulative;
  let low = 0;
  let high = cumulative.length - 2;
  if (high <= 0) return 0;
  while (low < high) {
    const middle = (low + high + 1) >>> 1;
    if (cumulative[middle] <= distance) low = middle;
    else high = middle - 1;
  }
  return low;
}

/**
 * Vertices per committed piece of a leg that is being drawn. Long legs are handed to the map in pieces so a frame
 * only re-sends the stretch behind the moving tip; short legs fit in one piece and are never split.
 */
export function chunkSizeFor(vertexCount: number): number {
  return Math.max(256, Math.ceil(vertexCount / 48));
}

/**
 * The drawn part of a leg up to its moving tip, kept as one array that grows and shrinks with progress so a frame
 * only touches the vertices passed since the previous one.
 */
export class PartialPath {
  /** Path vertices from the window start through the last one passed, followed by the tip. Handed to the map as-is. */
  readonly coordinates: LngLat[] = [];
  /** Where the drawn part ends. */
  readonly tip: LngLat = [0, 0];
  /** Path index of the first vertex held in `coordinates`. */
  firstVertex = 0;
  /** Path index of the last vertex before the tip. */
  lastVertex = 0;
  /** Meters from the start of the path to the tip. */
  distance = 0;
  private path: LegPath | null = null;
  private heldCount = 0;

  /** Starts drawing another leg (or none). */
  reset(path: LegPath | null): void {
    this.path = path;
    this.heldCount = 0;
    this.coordinates.length = 0;
  }

  /**
   * Cuts the path at `fraction` (0..1 of its length), keeping vertices from `startVertex` on. `tipOverride`, when
   * given, replaces the interpolated end point so the line ends exactly where the caller draws the vehicle.
   */
  update(fraction: number, tipOverride?: LngLat | null, startVertex = 0): void {
    const path = this.path;
    const coordinates = this.coordinates;
    if (!path || path.coordinates.length < 2) {
      coordinates.length = 0;
      this.heldCount = 0;
      return;
    }
    const source = path.coordinates;
    const distance = Math.min(Math.max(fraction, 0), 1) * path.length;
    const lastPassed = vertexIndexAt(path, distance);
    const firstHeld = Math.min(Math.max(startVertex, 0), lastPassed);
    if (firstHeld !== this.firstVertex) {
      this.firstVertex = firstHeld;
      this.heldCount = 0;
    }
    this.lastVertex = lastPassed;
    this.distance = distance;
    const heldCount = lastPassed - firstHeld + 1;

    coordinates.length = Math.min(this.heldCount, heldCount);
    for (let index = coordinates.length; index < heldCount; index++) coordinates.push(source[firstHeld + index]);
    this.heldCount = heldCount;

    const start = source[lastPassed];
    const tip = this.tip;
    if (tipOverride) {
      tip[0] = unwrapLongitude(tipOverride[0], start[0]);
      tip[1] = tipOverride[1];
    } else {
      const end = source[lastPassed + 1];
      const segmentLength = path.cumulative[lastPassed + 1] - path.cumulative[lastPassed];
      const along = segmentLength > 0 ? Math.min(1, (distance - path.cumulative[lastPassed]) / segmentLength) : 0;
      tip[0] = start[0] + (end[0] - start[0]) * along;
      tip[1] = start[1] + (end[1] - start[1]) * along;
    }
    coordinates.push(tip);
  }
}
