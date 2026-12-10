import { describe, expect, it } from 'vitest';
import type { LngLat } from '../../core/types';
import { coordinateAt, pathBetween, simplifyStroke, smoothStroke, visiblePoint, type MapProjector } from './stageGeometry';

/** A flat map, 4 px per degree, with longitude 0 / latitude 0 at (400, 200). */
const flatMap: MapProjector = {
  project: ([longitude, latitude]) => [400 + longitude * 4, 200 - latitude * 4],
  unproject: ([x, y]) => [(x - 400) / 4, (200 - y) / 4],
};

/** A globe seen from above longitude 0: only the near hemisphere is on screen, and a far-side coordinate gets the
 *  position of the near-side point in front of it, as MapLibre's globe does. */
const globe: MapProjector = {
  project: ([longitude, latitude]) => [400 + Math.sin((longitude * Math.PI) / 180) * 300, 200 - latitude * 2],
  unproject: ([x, y]) => {
    const sine = (x - 400) / 300;
    return [Math.abs(sine) <= 1 ? (Math.asin(sine) * 180) / Math.PI : sine > 0 ? 90 : -90, (200 - y) / 2];
  },
};

describe('simplifyStroke', () => {
  it('takes the tremor out of a straight stroke and keeps its corner', () => {
    const stroke: number[] = [];
    for (let x = 0; x <= 100; x += 5) stroke.push(x, x % 10 === 0 ? 0.6 : -0.6);
    for (let y = 5; y <= 100; y += 5) stroke.push(y % 10 === 0 ? 100.6 : 99.4, y);

    const simplified = simplifyStroke(stroke, 1.5);

    expect(simplified).toHaveLength(6);
    expect(simplified.slice(0, 2)).toEqual(stroke.slice(0, 2));
    expect(simplified.slice(-2)).toEqual(stroke.slice(-2));
    expect(Math.hypot(simplified[2] - 100, simplified[3])).toBeLessThan(6);
  });
});

describe('smoothStroke', () => {
  it('rounds a corner off without moving the ends or leaving the stroke', () => {
    const smoothed = smoothStroke([0, 0, 100, 0, 100, 100], 2);

    expect(smoothed.slice(0, 2)).toEqual([0, 0]);
    expect(smoothed.slice(-2)).toEqual([100, 100]);
    expect(smoothed.length).toBeGreaterThan(8);
    for (let index = 0; index < smoothed.length; index += 2) {
      const [x, y] = [smoothed[index], smoothed[index + 1]];
      expect(Math.hypot(x - 100, y)).not.toBeLessThan(index > 0 && index < smoothed.length - 2 ? 10 : 100);
      expect(y).toBeLessThanOrEqual(x);
    }
    for (let index = 2; index < smoothed.length - 2; index += 2) {
      const inward = Math.atan2(smoothed[index + 1] - smoothed[index - 1], smoothed[index] - smoothed[index - 2]);
      const outward = Math.atan2(smoothed[index + 3] - smoothed[index + 1], smoothed[index + 2] - smoothed[index]);
      expect(Math.abs(outward - inward)).toBeLessThan(Math.PI / 4);
    }
  });
});

describe('pathBetween', () => {
  it('lays points along the line seen on screen, close enough together and without the two ends', () => {
    const path: LngLat[] = [];

    pathBetween(flatMap, [0, 0], [30, 40], 0, path);

    expect(path.length).toBeGreaterThanOrEqual(19);
    for (const [longitude, latitude] of path) expect(latitude / longitude).toBeCloseTo(40 / 30, 6);
    expect(path[0][0]).toBeGreaterThan(0);
    expect(path[path.length - 1][0]).toBeLessThan(30);
  });

  it('still connects two coordinates when one is behind the globe, along the flat map instead of the screen', () => {
    const path: LngLat[] = [];

    pathBetween(globe, [10, 0], [170, 0], 0, path);

    expect(path.length).toBeGreaterThan(10);
    const longitudes = path.map((point) => point[0]);
    expect(longitudes).toEqual([...longitudes].sort((a, b) => a - b));
    expect(longitudes[0]).toBeGreaterThan(10);
    expect(longitudes[longitudes.length - 1]).toBeLessThan(170);
    for (const point of path) expect(point[1]).toBeCloseTo(0, 6);
  });

  it('takes the short way across the date line', () => {
    const path: LngLat[] = [];

    pathBetween(flatMap, [170, 10], [-170, 10], 180, path);

    expect(path.length).toBeGreaterThan(0);
    for (const [longitude] of path) expect(Math.abs(longitude)).toBeGreaterThan(170);
  });
});

describe('positions on a globe', () => {
  it('has no coordinate for the space around the globe and no position for a stop behind it', () => {
    expect(coordinateAt(globe, 400, 200)).toEqual([0, 0]);
    expect(coordinateAt(globe, 760, 200)).toBeNull();
    expect(visiblePoint(globe, [45, 20], 0)).not.toBeNull();
    expect(visiblePoint(globe, [135, 20], 0)).toBeNull();
  });
});
