import { distanceMeters } from '../core/geo';
import type { LngLat } from '../core/types';

export function distanceKm(from: LngLat, to: LngLat): number {
  return distanceMeters(from, to) / 1000;
}

const DEGREES_TO_RADIANS = Math.PI / 180;
/** Sine of the largest angle off the great circle still counted as on it: about 60 m, far above rounding, far below any recorded track. */
const GREAT_CIRCLE_TOLERANCE = 1e-5;

function unitVector(point: LngLat): [number, number, number] {
  const latitude = point[1] * DEGREES_TO_RADIANS;
  const longitude = point[0] * DEGREES_TO_RADIANS;
  return [Math.cos(latitude) * Math.cos(longitude), Math.cos(latitude) * Math.sin(longitude), Math.sin(latitude)];
}

/** Whether every point of `path` lies on the great circle through `from` and `to`, as a path generated between them does and a recorded track does not. */
export function followsGreatCircle(path: readonly LngLat[], from: LngLat, to: LngLat): boolean {
  const [ax, ay, az] = unitVector(from);
  const [bx, by, bz] = unitVector(to);
  const nx = ay * bz - az * by;
  const ny = az * bx - ax * bz;
  const nz = ax * by - ay * bx;
  const norm = Math.hypot(nx, ny, nz);
  // The same or opposite points have no single great circle to measure against.
  if (norm < 1e-9) return true;
  for (const point of path) {
    const [px, py, pz] = unitVector(point);
    if (Math.abs(nx * px + ny * py + nz * pz) / norm > GREAT_CIRCLE_TOLERANCE) return false;
  }
  return true;
}

export function samePath(a: readonly LngLat[], b: readonly LngLat[]): boolean {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index++) {
    if (Math.abs(a[index][0] - b[index][0]) > 1e-9 || Math.abs(a[index][1] - b[index][1]) > 1e-9) return false;
  }
  return true;
}
