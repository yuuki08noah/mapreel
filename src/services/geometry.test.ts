import { describe, expect, it } from 'vitest';
import type { LngLat } from '../core/types';
import { distanceMeters, mercatorX, mercatorY } from '../core/geo';
import { flightPathThrough } from './airroute';
import { flightArcPath, greatCirclePath, joinSections, makeLongitudesContinuous, simplifyPath } from './geometry';
import { directPath, travelDistanceMeters } from './routing';

const TOKYO: LngLat = [139.6917, 35.6895];
const LOS_ANGELES: LngLat = [-118.2437, 34.0522];

describe('directPath', () => {
  it('crosses the antimeridian with continuous longitudes on a flight from Tokyo to Los Angeles', () => {
    const path = directPath(TOKYO, LOS_ANGELES, 'flight');
    expect(path[0]).toEqual(TOKYO);
    expect(path[path.length - 1][0]).toBeCloseTo(LOS_ANGELES[0] + 360, 9);
    expect(path[path.length - 1][1]).toBe(LOS_ANGELES[1]);
    for (let index = 1; index < path.length; index++) {
      const step = path[index][0] - path[index - 1][0];
      expect(Math.abs(step)).toBeLessThan(3);
    }
    expect(path.some((point) => point[0] > 180)).toBe(true);
  });

  it('runs westwards past -180 on the way back', () => {
    const path = directPath(LOS_ANGELES, TOKYO, 'flight');
    expect(path[path.length - 1][0]).toBeCloseTo(TOKYO[0] - 360, 9);
    for (let index = 1; index < path.length; index++) expect(Math.abs(path[index][0] - path[index - 1][0])).toBeLessThan(3);
  });

  it('densifies a great circle to one point about every 50 km and bows it towards the pole', () => {
    const path = directPath(TOKYO, LOS_ANGELES, 'sea');
    const totalMeters = distanceMeters(TOKYO, LOS_ANGELES);
    expect(path.length).toBe(Math.ceil(totalMeters / 50_000) + 1);
    for (let index = 1; index < path.length; index++) {
      const stepMeters = distanceMeters(path[index - 1], path[index]);
      expect(stepMeters).toBeGreaterThan(45_000);
      expect(stepMeters).toBeLessThanOrEqual(50_001);
    }
    expect(Math.max(...path.map((point) => point[1]))).toBeGreaterThan(45);
  });

  it('adds a visible flight arc without bending sea routes', () => {
    expect(directPath(TOKYO, LOS_ANGELES, 'sea')).toEqual(greatCirclePath(TOKYO, LOS_ANGELES));
    expect(directPath(TOKYO, LOS_ANGELES, 'flight')).toEqual(flightArcPath(TOKYO, LOS_ANGELES));
    expect(directPath(TOKYO, LOS_ANGELES, 'flight')).not.toEqual(directPath(TOKYO, LOS_ANGELES, 'sea'));
  });

  it('draws a densified straight map line for the line mode, also the short way across the antimeridian', () => {
    const path = directPath(TOKYO, LOS_ANGELES, 'line');
    expect(path.length).toBeGreaterThan(100);
    expect(path[0]).toEqual(TOKYO);
    expect(path[path.length - 1][0]).toBeCloseTo(LOS_ANGELES[0] + 360, 9);
    expect(path[path.length - 1][1]).toBe(LOS_ANGELES[1]);
    const longitudeStep = path[1][0] - path[0][0];
    for (let index = 1; index < path.length; index++) {
      expect(path[index][0] - path[index - 1][0]).toBeCloseTo(longitudeStep, 9);
      expect(path[index][1]).toBeLessThanOrEqual(TOKYO[1]);
      expect(path[index][1]).toBeGreaterThanOrEqual(LOS_ANGELES[1]);
    }
  });

  it('returns just the two endpoints for a hop shorter than the densification step', () => {
    expect(directPath([126.97, 37.55], [127.0, 37.57], 'sea')).toEqual([
      [126.97, 37.55],
      [127.0, 37.57],
    ]);
  });
});

describe('flightArcPath', () => {
  it('preserves exact endpoints and visibly bows even a short flight', () => {
    const from: LngLat = [126.97, 37.55];
    const to: LngLat = [127.0, 37.57];
    const path = flightArcPath(from, to);
    expect(path[0]).toEqual(from);
    expect(path[path.length - 1]).toEqual(to);
    expect(path.length).toBeGreaterThanOrEqual(64);
    expect(path.length).toBeLessThanOrEqual(128);
  });

  it.each([
    [[0, 0], [8, 0]],
    [[8, 0], [0, 0]],
    [[1, -4], [1, 4]],
    [[1, 4], [1, -4]],
  ] as Array<[LngLat, LngLat]>)('bows to the left of travel from %s to %s', (from, to) => {
    const path = flightArcPath(from, to);
    const horizontal = mercatorX(to[0]) - mercatorX(from[0]);
    const vertical = mercatorY(to[1]) - mercatorY(from[1]);
    const length = Math.hypot(horizontal, vertical);
    const offsets = path.map((point, index) => {
      const fraction = index / (path.length - 1);
      const deltaX = mercatorX(point[0]) - (mercatorX(from[0]) + horizontal * fraction);
      const deltaY = mercatorY(point[1]) - (mercatorY(from[1]) + vertical * fraction);
      return (vertical * deltaX - horizontal * deltaY) / length;
    });
    expect(Math.min(...offsets)).toBeGreaterThanOrEqual(-1e-12);
    const peakFraction = Math.max(...offsets) / length;
    expect(peakFraction).toBeGreaterThanOrEqual(0.12);
    expect(peakFraction).toBeLessThanOrEqual(0.18);
    expect(offsets[1]).toBeLessThan(length * 0.001);
    expect(offsets[offsets.length - 2]).toBeLessThan(length * 0.001);
  });

  it('keeps coincident stops finite', () => {
    expect(flightArcPath(TOKYO, TOKYO)).toEqual([TOKYO, TOKYO]);
  });
});

describe('travelDistanceMeters', () => {
  it('uses endpoint great-circle distance for flights instead of their longer visual arc', () => {
    const from: LngLat = [0, 0];
    const to: LngLat = [8, 0];
    const path = flightArcPath(from, to);
    const flightDistance = travelDistanceMeters('flight', from, to, path);
    expect(flightDistance).toBe(distanceMeters(from, to));
    expect(travelDistanceMeters('line', from, to, path)).toBeGreaterThan(flightDistance * 1.04);
  });

  it('sums the actual geometry for ground and sea travel', () => {
    const from: LngLat = [0, 0];
    const to: LngLat = [1, 0];
    const via: LngLat = [0.5, 1];
    const expected = distanceMeters(from, via) + distanceMeters(via, to);
    for (const mode of ['drive', 'train', 'walk', 'bike', 'sea', 'line'] as const) {
      expect(travelDistanceMeters(mode, from, to, [from, via, to])).toBe(expected);
    }
  });
});

describe('simplifyPath', () => {
  const wigglyPath = (count: number): LngLat[] =>
    Array.from({ length: count }, (_, index): LngLat => {
      const progress = index / (count - 1);
      return [120 + progress * 20 + Math.sin(index * 0.7) * 0.01, 30 + Math.sin(progress * 40) * 2 + Math.cos(index * 1.3) * 0.01];
    });

  it('keeps both endpoints, the point order and the budget', () => {
    const path = wigglyPath(20_000);
    const simplified = simplifyPath(path, 3000);
    expect(simplified.length).toBeLessThanOrEqual(3000);
    expect(simplified.length).toBeGreaterThan(2900);
    expect(simplified[0]).toBe(path[0]);
    expect(simplified[simplified.length - 1]).toBe(path[path.length - 1]);
    let cursor = 0;
    for (const point of simplified) {
      cursor = path.indexOf(point, cursor);
      expect(cursor).toBeGreaterThanOrEqual(0);
    }
  });

  it('returns the path itself when it is already within the budget', () => {
    const path = wigglyPath(500);
    expect(simplifyPath(path, 3000)).toBe(path);
  });

  it('keeps the corners and drops the points that lie on straight stretches', () => {
    const corners: LngLat[] = [[0, 0], [10, 0], [10, 10], [20, 10], [20, 0]];
    const path: LngLat[] = [];
    for (let corner = 0; corner < corners.length - 1; corner++) {
      for (let step = 0; step < 200; step++) {
        const fraction = step / 200;
        path.push([
          corners[corner][0] + (corners[corner + 1][0] - corners[corner][0]) * fraction,
          corners[corner][1] + (corners[corner + 1][1] - corners[corner][1]) * fraction,
        ]);
      }
    }
    path.push(corners[corners.length - 1]);
    const simplified = simplifyPath(path, 40);
    for (const corner of corners) {
      expect(simplified.some((point) => Math.abs(point[0] - corner[0]) < 1e-9 && Math.abs(point[1] - corner[1]) < 1e-9)).toBe(true);
    }
    expect(simplified.length).toBeLessThanOrEqual(40);
  });

  it('keeps a round trip that ends where it starts', () => {
    const loop: LngLat[] = Array.from({ length: 5000 }, (_, index): LngLat => {
      const angle = (index / 4999) * 2 * Math.PI;
      return [127 + Math.cos(angle), 37 + Math.sin(angle)];
    });
    const simplified = simplifyPath(loop, 100);
    expect(simplified.length).toBe(100);
    expect(Math.min(...simplified.map((point) => point[0]))).toBeLessThan(126.01);
  });

  it('reduces a huge run of identical points without going quadratic', () => {
    const parked: LngLat[] = Array.from({ length: 200_000 }, (): LngLat => [127, 37]);
    expect(simplifyPath(parked, 3000)).toEqual([[127, 37], [127, 37]]);
  });
});

describe('makeLongitudesContinuous', () => {
  it('removes the jump at ±180 without touching the original points', () => {
    const first: LngLat = [179.5, -16.8];
    const second: LngLat = [-179.9, -16.9];
    const path = makeLongitudesContinuous([first, second, [-179.2, -17]], 179.5);
    expect(path[0][0]).toBe(179.5);
    expect(path[1][0]).toBeCloseTo(180.1, 9);
    expect(path[2][0]).toBeCloseTo(180.8, 9);
    expect(second).toEqual([-179.9, -16.9]);
  });
});

describe('joinSections', () => {
  it('lays the sections end to end without repeating a joint', () => {
    expect(joinSections([[[0, 0], [1, 1]], [[1, 1], [2, 0]], [[2, 0], [3, 3]]])).toEqual([[0, 0], [1, 1], [2, 0], [3, 3]]);
  });

  it('keeps both sides of a gap between sections', () => {
    expect(joinSections([[[0, 0], [1, 1]], [[1.5, 1], [2, 0]]])).toEqual([[0, 0], [1, 1], [1.5, 1], [2, 0]]);
  });

  it('moves a section by whole turns to start where the one before ended', () => {
    expect(joinSections([[[170, 0], [185, 1]], [[-175, 1], [-170, 2]]])).toEqual([[170, 0], [185, 1], [190, 2]]);
  });
});

describe('directPath through via points', () => {
  const SEOUL: LngLat = [126.978, 37.5665];
  const GANGNEUNG: LngLat = [128.8961, 37.7519];
  const BUSAN: LngLat = [129.0756, 35.1796];
  const isGangneung = (point: LngLat): boolean => point[0] === GANGNEUNG[0] && point[1] === GANGNEUNG[1];

  it('draws a line straight from via point to via point, densified, passing each via point once', () => {
    for (const mode of ['line', 'drive', 'train'] as const) {
      const path = directPath(SEOUL, BUSAN, mode, [GANGNEUNG]);
      expect(path[0]).toEqual(SEOUL);
      expect(path[path.length - 1]).toEqual(BUSAN);
      expect(path.filter(isGangneung)).toHaveLength(1);
      expect(path.length).toBe(Math.ceil(distanceMeters(SEOUL, GANGNEUNG) / 50_000) + Math.ceil(distanceMeters(GANGNEUNG, BUSAN) / 50_000) + 1);
      for (let index = 1; index < path.length; index++) expect(distanceMeters(path[index - 1], path[index])).toBeLessThanOrEqual(50_001);
    }
  });

  it('keeps longitudes continuous across the antimeridian whichever side a via point is given on', () => {
    const from: LngLat = [170, -10];
    const to: LngLat = [-170, -15];
    const path = directPath(from, to, 'line', [[-175, -12]]);
    expect(directPath(from, to, 'line', [[185, -12]])).toEqual(path);
    expect(path).toContainEqual([185, -12]);
    expect(path[path.length - 1]).toEqual([190, -15]);
    for (let index = 1; index < path.length; index++) expect(Math.abs(path[index][0] - path[index - 1][0])).toBeLessThan(1);
  });

  it('draws boat stand-ins on great circles from via point to via point', () => {
    const via: LngLat = [-150, 45];
    const path = directPath(TOKYO, LOS_ANGELES, 'sea', [via]);
    expect(path).toEqual(joinSections([greatCirclePath(TOKYO, via), greatCirclePath(via, LOS_ANGELES)]));
    expect(path.some((vertex) => Math.abs(vertex[0] - (via[0] + 360)) < 1e-9 && vertex[1] === via[1])).toBe(true);
    expect(path[path.length - 1][0]).toBeCloseTo(LOS_ANGELES[0] + 360, 9);
  });

  it('curves a flight smoothly through its via points', () => {
    expect(directPath(SEOUL, BUSAN, 'flight', [GANGNEUNG])).toEqual(flightPathThrough([SEOUL, GANGNEUNG, BUSAN]));
  });

  it('draws the plain path for an empty via list or via points on top of the stops', () => {
    for (const mode of ['flight', 'drive', 'bus', 'bike', 'walk', 'train', 'sea', 'line'] as const) {
      const plain = directPath(TOKYO, LOS_ANGELES, mode);
      expect(directPath(TOKYO, LOS_ANGELES, mode, [])).toEqual(plain);
      expect(directPath(TOKYO, LOS_ANGELES, mode, [TOKYO, [LOS_ANGELES[0] + 360, LOS_ANGELES[1]]])).toEqual(plain);
    }
  });
});
