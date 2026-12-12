import type { LngLat, TravelMode, Viewport } from './types';

export type Bounds = readonly [readonly [number, number], readonly [number, number]];

export const EARTH_RADIUS = 6_371_008.8;
export const EARTH_CIRCUMFERENCE = 2 * Math.PI * EARTH_RADIUS;
const DEGREES_TO_RADIANS = Math.PI / 180;
const MAX_LATITUDE = 85.0511287798066;

export function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}

export function normalizeLongitude(longitude: number): number {
  return ((longitude + 180) % 360 + 360) % 360 - 180;
}

export function unwrapLongitude(longitude: number, reference: number): number {
  return reference + normalizeLongitude(longitude - reference);
}

export function mercatorX(longitude: number): number {
  return (longitude + 180) / 360;
}

export function mercatorY(latitude: number): number {
  const radians = clamp(latitude, -MAX_LATITUDE, MAX_LATITUDE) * DEGREES_TO_RADIANS;
  return (1 - Math.asinh(Math.tan(radians)) / Math.PI) / 2;
}

export function longitudeFromMercator(x: number): number {
  return normalizeLongitude(x * 360 - 180);
}

export function latitudeFromMercator(y: number): number {
  return Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) / DEGREES_TO_RADIANS;
}

export function distanceMeters(a: readonly [number, number], b: readonly [number, number]): number {
  const latitudeA = a[1] * DEGREES_TO_RADIANS;
  const latitudeB = b[1] * DEGREES_TO_RADIANS;
  const latitudeSine = Math.sin((latitudeB - latitudeA) / 2);
  const longitudeSine = Math.sin((b[0] - a[0]) * DEGREES_TO_RADIANS / 2);
  const haversine = latitudeSine * latitudeSine + Math.cos(latitudeA) * Math.cos(latitudeB) * longitudeSine * longitudeSine;
  return 2 * EARTH_RADIUS * Math.asin(Math.sqrt(clamp(haversine, 0, 1)));
}

const pathLengths = new WeakMap<readonly LngLat[], number>();

/** Length along a path; cached per array because routed geometries are immutable and can hold thousands of points. */
export function pathLengthMeters(path: readonly LngLat[]): number {
  const cached = pathLengths.get(path);
  if (cached !== undefined) return cached;
  let total = 0;
  for (let index = 1; index < path.length; index++) total += distanceMeters(path[index - 1]!, path[index]!);
  pathLengths.set(path, total);
  return total;
}

/** How far a leg takes the traveller. A flight counts the great-circle distance between its stops, not the arc drawn on the map;
 *  anything else counts its path, or the distance between its stops until it has one. */
export function travelDistanceMeters(mode: TravelMode, from: LngLat, to: LngLat, geometry: readonly LngLat[], via?: readonly LngLat[]): number {
  if (mode === 'flight' || geometry.length < 2) {
    if (!via || via.length === 0) return distanceMeters(from, to);
    let total = 0;
    let previous = from;
    for (const point of [...via, to]) {
      total += distanceMeters(previous, point);
      previous = point;
    }
    return total;
  }
  return pathLengthMeters(geometry);
}

export function fitBounds(bounds: Bounds, viewport: Viewport, padding: number): { center: LngLat; zoom: number } {
  const west = bounds[0][0];
  let east = bounds[1][0];
  if (east < west) east += 360;
  const left = mercatorX(west);
  const right = mercatorX(east);
  const top = mercatorY(Math.max(bounds[0][1], bounds[1][1]));
  const bottom = mercatorY(Math.min(bounds[0][1], bounds[1][1]));
  const width = Math.max(1, viewport.width - 2 * padding);
  const height = Math.max(1, viewport.height - 2 * padding);
  const horizontalScale = right === left ? Infinity : width / (512 * (right - left));
  const verticalScale = bottom === top ? Infinity : height / (512 * (bottom - top));
  return {
    center: [longitudeFromMercator((left + right) / 2), latitudeFromMercator((top + bottom) / 2)],
    zoom: clamp(Math.log2(Math.min(horizontalScale, verticalScale)), -2, 20),
  };
}
