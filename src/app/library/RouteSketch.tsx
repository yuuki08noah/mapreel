import { memo, useMemo } from 'react';
import type { Film, LngLat } from '../../core/types';

const WIDTH = 160;
const HEIGHT = 90;
const PADDING = 14;
const MAX_POINTS_PER_LEG = 24;

interface Sketch {
  path: string;
  stops: { x: number; y: number }[];
}

function buildSketch(film: Film): Sketch | null {
  if (film.stops.length === 0) return null;
  const points: LngLat[] = [];
  const stopPointIndexes: number[] = [];
  let previousLongitude = film.stops[0].lngLat[0];
  // Longitudes are unwrapped against the previous point so a route across the antimeridian stays one stroke.
  const push = (lngLat: LngLat) => {
    let longitude = lngLat[0];
    while (longitude - previousLongitude > 180) longitude -= 360;
    while (longitude - previousLongitude < -180) longitude += 360;
    previousLongitude = longitude;
    points.push([longitude, lngLat[1]]);
  };
  film.stops.forEach((stop, index) => {
    stopPointIndexes.push(points.length);
    push(stop.lngLat);
    const geometry = film.legs[index]?.geometry;
    if (!geometry || geometry.length < 3) return;
    const step = Math.max(1, Math.ceil(geometry.length / MAX_POINTS_PER_LEG));
    for (let pointIndex = step; pointIndex < geometry.length - 1; pointIndex += step) push(geometry[pointIndex]);
  });

  let west = Infinity;
  let east = -Infinity;
  let south = Infinity;
  let north = -Infinity;
  for (const [longitude, latitude] of points) {
    west = Math.min(west, longitude);
    east = Math.max(east, longitude);
    south = Math.min(south, latitude);
    north = Math.max(north, latitude);
  }
  const longitudeScale = Math.cos((((south + north) / 2) * Math.PI) / 180);
  const spanX = Math.max((east - west) * longitudeScale, 1e-6);
  const spanY = Math.max(north - south, 1e-6);
  const scale = Math.min((WIDTH - PADDING * 2) / spanX, (HEIGHT - PADDING * 2) / spanY);
  const offsetX = (WIDTH - spanX * scale) / 2;
  const offsetY = (HEIGHT - spanY * scale) / 2;
  const projected = points.map(([longitude, latitude]) => ({
    x: offsetX + (longitude - west) * longitudeScale * scale,
    y: offsetY + (north - latitude) * scale,
  }));
  const path = projected.map((point, index) => `${index === 0 ? 'M' : 'L'}${point.x.toFixed(1)} ${point.y.toFixed(1)}`).join('');
  return { path, stops: stopPointIndexes.map((pointIndex) => projected[pointIndex]) };
}

/** A tiny tile-free drawing of the route, so a card is recognisable without loading a map. */
export const RouteSketch = memo(function RouteSketch({ film }: { film: Film }) {
  const sketch = useMemo(() => buildSketch(film), [film.stops, film.legs]);
  return (
    <svg className="route-sketch" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} aria-hidden="true" focusable="false">
      {sketch ? (
        <>
          <path className="route-sketch__line" d={sketch.path} />
          {sketch.stops.map((point, index) => (
            <circle key={index} className="route-sketch__stop" cx={point.x} cy={point.y} r={index === 0 || index === sketch.stops.length - 1 ? 3.2 : 2.2} />
          ))}
        </>
      ) : (
        <path className="route-sketch__empty" d={`M${PADDING} ${HEIGHT / 2}H${WIDTH - PADDING}`} />
      )}
    </svg>
  );
});
