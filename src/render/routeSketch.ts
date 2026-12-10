import type { LngLat } from '../core/types';

const MAX_LATITUDE = 85;

function mercatorLatitude(latitude: number): number {
  const clamped = Math.max(-MAX_LATITUDE, Math.min(MAX_LATITUDE, latitude));
  return (Math.log(Math.tan(Math.PI / 4 + (clamped * Math.PI) / 360)) * 180) / Math.PI;
}

/**
 * Fits coordinates into a `width` x `height` box as x,y pairs, keeping the route's shape (Web Mercator).
 * Longitudes are unwrapped against the previous point so a route across the antimeridian stays compact.
 */
export function sketchPoints(coordinates: readonly LngLat[], width: number, height: number, padding: number): Float32Array {
  const points = new Float32Array(coordinates.length * 2);
  if (coordinates.length === 0) return points;

  let previousLongitude = coordinates[0][0];
  let west = Infinity;
  let east = -Infinity;
  let south = Infinity;
  let north = -Infinity;
  for (let index = 0; index < coordinates.length; index++) {
    let longitude = coordinates[index][0];
    while (longitude - previousLongitude > 180) longitude -= 360;
    while (longitude - previousLongitude < -180) longitude += 360;
    previousLongitude = longitude;
    const y = mercatorLatitude(coordinates[index][1]);
    points[index * 2] = longitude;
    points[index * 2 + 1] = y;
    west = Math.min(west, longitude);
    east = Math.max(east, longitude);
    south = Math.min(south, y);
    north = Math.max(north, y);
  }

  const spanX = east - west;
  const spanY = north - south;
  const innerWidth = Math.max(1, width - padding * 2);
  const innerHeight = Math.max(1, height - padding * 2);
  // A single place (or several at one spot) has no extent to fit; it sits in the middle.
  const scale = spanX <= 1e-9 && spanY <= 1e-9 ? 0 : Math.min(innerWidth / Math.max(spanX, 1e-9), innerHeight / Math.max(spanY, 1e-9));
  const offsetX = (width - spanX * scale) / 2;
  const offsetY = (height - spanY * scale) / 2;
  for (let index = 0; index < coordinates.length; index++) {
    points[index * 2] = offsetX + (points[index * 2] - west) * scale;
    points[index * 2 + 1] = offsetY + (north - points[index * 2 + 1]) * scale;
  }
  return points;
}
