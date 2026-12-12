import type { LngLat } from '../core/types';
import { EARTH_RADIUS, distanceMeters, latitudeFromMercator, mercatorY, normalizeLongitude, unwrapLongitude } from '../core/geo';

export const DENSIFY_STEP_METERS = 50_000;

const DEGREES_TO_RADIANS = Math.PI / 180;
const RADIANS_TO_DEGREES = 180 / Math.PI;
const JOINT_TOLERANCE_DEGREES = 1e-6;

/** Longitude in [-180, 180]. In-range values come back bit-exact; the modulo in normalizeLongitude would add rounding noise. */
export function wrapLongitude(longitude: number): number {
  return longitude >= -180 && longitude <= 180 ? longitude : normalizeLongitude(longitude);
}

/** `longitude` moved by whole turns to within 180° of `reference`; returned bit-exact when it already is. */
export function continuousLongitude(longitude: number, reference: number): number {
  return Math.abs(longitude - reference) <= 180 ? longitude : unwrapLongitude(longitude, reference);
}

/** "37.5559, 126.9706": the name of a place nothing better is known about. */
export function coordinateLabel(lngLat: LngLat): string {
  return `${lngLat[1].toFixed(4)}, ${wrapLongitude(lngLat[0]).toFixed(4)}`;
}

/** Straight on a Mercator map (rhumb line), taking the short way round; longitudes stay continuous past ±180. */
export function straightPath(from: LngLat, to: LngLat, stepMeters = DENSIFY_STEP_METERS): LngLat[] {
  const segmentCount = Math.max(1, Math.ceil(distanceMeters(from, to) / stepMeters));
  const endLongitude = continuousLongitude(to[0], from[0]);
  const startY = mercatorY(from[1]);
  const endY = mercatorY(to[1]);
  const path = new Array<LngLat>(segmentCount + 1);
  path[0] = [from[0], from[1]];
  for (let index = 1; index < segmentCount; index++) {
    const fraction = index / segmentCount;
    path[index] = [
      from[0] + (endLongitude - from[0]) * fraction,
      latitudeFromMercator(startY + (endY - startY) * fraction),
    ];
  }
  path[segmentCount] = [endLongitude, to[1]];
  return path;
}

/** Great-circle path sampled every `stepMeters`; longitudes stay continuous past ±180 instead of jumping. */
export function greatCirclePath(from: LngLat, to: LngLat, stepMeters = DENSIFY_STEP_METERS): LngLat[] {
  const distance = distanceMeters(from, to);
  const segmentCount = Math.max(1, Math.ceil(distance / stepMeters));
  const angle = distance / EARTH_RADIUS;
  const angleSine = Math.sin(angle);
  // Antipodal endpoints have no unique great circle.
  if (segmentCount === 1 || angleSine < 1e-9) return straightPath(from, to, stepMeters);

  const fromLatitude = from[1] * DEGREES_TO_RADIANS;
  const fromLongitude = from[0] * DEGREES_TO_RADIANS;
  const toLatitude = to[1] * DEGREES_TO_RADIANS;
  const toLongitude = to[0] * DEGREES_TO_RADIANS;
  const fromX = Math.cos(fromLatitude) * Math.cos(fromLongitude);
  const fromY = Math.cos(fromLatitude) * Math.sin(fromLongitude);
  const fromZ = Math.sin(fromLatitude);
  const toX = Math.cos(toLatitude) * Math.cos(toLongitude);
  const toY = Math.cos(toLatitude) * Math.sin(toLongitude);
  const toZ = Math.sin(toLatitude);

  const path = new Array<LngLat>(segmentCount + 1);
  path[0] = [from[0], from[1]];
  let previousLongitude = from[0];
  for (let index = 1; index < segmentCount; index++) {
    const fraction = index / segmentCount;
    const fromWeight = Math.sin((1 - fraction) * angle) / angleSine;
    const toWeight = Math.sin(fraction * angle) / angleSine;
    const x = fromWeight * fromX + toWeight * toX;
    const y = fromWeight * fromY + toWeight * toY;
    const z = fromWeight * fromZ + toWeight * toZ;
    previousLongitude = continuousLongitude(Math.atan2(y, x) * RADIANS_TO_DEGREES, previousLongitude);
    path[index] = [previousLongitude, Math.atan2(z, Math.hypot(x, y)) * RADIANS_TO_DEGREES];
  }
  path[segmentCount] = [continuousLongitude(to[0], previousLongitude), to[1]];
  return path;
}

export function flightArcPath(from: LngLat, to: LngLat): LngLat[] {
  const distance = distanceMeters(from, to);
  if (distance === 0) return [[from[0], from[1]], [continuousLongitude(to[0], from[0]), to[1]]];
  const path = greatCirclePath(from, to, distance / 96);
  const last = path[path.length - 1];
  const horizontalSpan = (last[0] - from[0]) / 360;
  const verticalSpan = mercatorY(to[1]) - mercatorY(from[1]);
  for (let index = 1; index < path.length - 1; index++) {
    const fraction = index / (path.length - 1);
    const bow = 0.15 * Math.sin(Math.PI * fraction) ** 2;
    const point = path[index];
    path[index] = [
      point[0] + verticalSpan * bow * 360,
      latitudeFromMercator(mercatorY(point[1]) - horizontalSpan * bow),
    ];
  }
  return makeLongitudesContinuous(path, from[0]);
}

/** Rewrites longitudes so consecutive points never jump across ±180; the first point lands next to `referenceLongitude`.
 *  Replaces array entries, never mutates a point tuple (tuples may be shared with other paths). */
export function makeLongitudesContinuous(path: LngLat[], referenceLongitude: number): LngLat[] {
  let previousLongitude = referenceLongitude;
  for (let index = 0; index < path.length; index++) {
    const point = path[index];
    const longitude = continuousLongitude(point[0], previousLongitude);
    if (longitude !== point[0]) path[index] = [longitude, point[1]];
    previousLongitude = longitude;
  }
  return path;
}

/** The sections laid end to end, each moved by whole turns to start where the one before ended, without repeating the
 *  joint when a section starts on it. Shares point tuples with the sections. */
export function joinSections(sections: readonly (readonly LngLat[])[]): LngLat[] {
  const joined = sections[0].slice();
  for (let sectionIndex = 1; sectionIndex < sections.length; sectionIndex++) {
    const section = sections[sectionIndex];
    const joint = joined[joined.length - 1];
    const shift = 360 * Math.round((joint[0] - section[0][0]) / 360);
    const startsOnJoint =
      Math.abs(section[0][0] + shift - joint[0]) <= JOINT_TOLERANCE_DEGREES && Math.abs(section[0][1] - joint[1]) <= JOINT_TOLERANCE_DEGREES;
    for (let index = startsOnJoint ? 1 : 0; index < section.length; index++) {
      const point = section[index];
      joined.push(shift === 0 ? point : [point[0] + shift, point[1]]);
    }
  }
  return joined;
}

/** Douglas-Peucker reduced to a point budget: keeps the `maximumPoints` most significant points (endpoints always),
 *  which equals running the classic algorithm at the tolerance that yields that many points.
 *  Deviation is measured on the Mercator plane, i.e. as seen on the map. Returns `points` itself when already small enough. */
export function simplifyPath(points: LngLat[], maximumPoints: number): LngLat[] {
  const count = points.length;
  if (count <= 2 || count <= maximumPoints) return points;
  const interiorBudget = maximumPoints - 2;
  if (interiorBudget <= 0) return [points[0], points[count - 1]];

  const xs = new Float64Array(count);
  const ys = new Float64Array(count);
  for (let index = 0; index < count; index++) {
    xs[index] = points[index][0] / 360;
    ys[index] = mercatorY(points[index][1]);
  }

  // importance[i] = squared deviation at which the classic recursion would keep point i,
  // capped by its parent split so that thresholding always yields a valid Douglas-Peucker result.
  const importance = new Float64Array(count);
  const ranges: number[] = [0, count - 1];
  const limits: number[] = [Infinity];
  while (ranges.length > 0) {
    const last = ranges.pop() as number;
    const first = ranges.pop() as number;
    const limit = limits.pop() as number;
    if (last - first < 2) continue;

    const startX = xs[first];
    const startY = ys[first];
    const deltaX = xs[last] - startX;
    const deltaY = ys[last] - startY;
    const lengthSquared = deltaX * deltaX + deltaY * deltaY;
    let farthestIndex = first + 1;
    let farthestDistance = 0;
    for (let index = first + 1; index < last; index++) {
      const offsetX = xs[index] - startX;
      const offsetY = ys[index] - startY;
      let along = lengthSquared > 0 ? (offsetX * deltaX + offsetY * deltaY) / lengthSquared : 0;
      along = along < 0 ? 0 : along > 1 ? 1 : along;
      const perpendicularX = offsetX - along * deltaX;
      const perpendicularY = offsetY - along * deltaY;
      const distance = perpendicularX * perpendicularX + perpendicularY * perpendicularY;
      if (distance > farthestDistance) {
        farthestDistance = distance;
        farthestIndex = index;
      }
    }
    // Everything in between lies on the segment: nothing to keep, and splitting further would go quadratic.
    if (farthestDistance === 0) continue;

    const value = Math.min(farthestDistance, limit);
    importance[farthestIndex] = value;
    ranges.push(first, farthestIndex, farthestIndex, last);
    limits.push(value, value);
  }

  const ranked = importance.slice(1, count - 1).sort();
  const threshold = ranked[ranked.length - interiorBudget];
  let tiesAllowed = interiorBudget;
  for (let index = ranked.length - 1; index >= 0 && ranked[index] > threshold; index--) tiesAllowed--;

  const simplified: LngLat[] = [points[0]];
  for (let index = 1; index < count - 1; index++) {
    const value = importance[index];
    if (value > threshold || (value === threshold && value > 0 && tiesAllowed-- > 0)) simplified.push(points[index]);
  }
  simplified.push(points[count - 1]);
  return simplified;
}
