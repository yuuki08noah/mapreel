import { distanceMeters } from '../core/geo';
import type { LngLat } from '../core/types';

export function distanceKm(from: LngLat, to: LngLat): number {
  return distanceMeters(from, to) / 1000;
}

const pathLengths = new WeakMap<LngLat[], number>();

/** Length along a path; cached per geometry array because routed geometries are immutable and can hold thousands of points. */
export function pathLengthKm(path: LngLat[]): number {
  const cached = pathLengths.get(path);
  if (cached !== undefined) return cached;
  let total = 0;
  for (let index = 1; index < path.length; index++) total += distanceKm(path[index - 1], path[index]);
  pathLengths.set(path, total);
  return total;
}
