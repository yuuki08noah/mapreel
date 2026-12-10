import { describe, expect, it } from 'vitest';
import type { LngLat } from '../core/types';
import { sketchPoints } from './routeSketch';

const SEOUL: LngLat = [126.978, 37.5665];
const TOKYO: LngLat = [139.6917, 35.6895];
const LOS_ANGELES: LngLat = [-118.2437, 34.0522];

describe('sketchPoints', () => {
  it('fits the route inside the padded box, west on the left and north on top', () => {
    const points = sketchPoints([SEOUL, TOKYO], 200, 100, 10);
    expect(points[0]).toBeCloseTo(10, 3);
    expect(points[2]).toBeCloseTo(190, 3);
    expect(points[1]).toBeLessThan(points[3]);
    for (const value of [points[1], points[3]]) {
      expect(value).toBeGreaterThanOrEqual(10);
      expect(value).toBeLessThanOrEqual(90);
    }
  });

  it('draws a Pacific crossing the short way round', () => {
    const points = sketchPoints([SEOUL, TOKYO, LOS_ANGELES], 300, 100, 0);
    // Going east across the antimeridian keeps Tokyo between Seoul and Los Angeles.
    expect(points[0]).toBeLessThan(points[2]);
    expect(points[2]).toBeLessThan(points[4]);
    expect(points[2] - points[0]).toBeLessThan((points[4] - points[0]) * 0.2);
  });

  it('centres a route without extent', () => {
    expect(Array.from(sketchPoints([SEOUL], 120, 80, 12))).toEqual([60, 40]);
    expect(Array.from(sketchPoints([SEOUL, SEOUL], 120, 80, 12))).toEqual([60, 40, 60, 40]);
    expect(sketchPoints([], 120, 80, 12)).toHaveLength(0);
  });
});
