import { describe, expect, it } from 'vitest';
import type { LngLat } from '../core/types';
import { PartialPath, buildLegPath, chunkSizeFor, haversineMeters, vertexIndexAt } from './routeGeometry';

const equator = (longitudes: number[]): LngLat[] => longitudes.map((longitude) => [longitude, 0]);

describe('buildLegPath', () => {
  it('keeps a path that crosses the antimeridian continuous instead of wrapping around the world', () => {
    const path = buildLegPath([
      [170, 10],
      [179, 10],
      [-179, 10],
      [-170, 10],
    ]);
    expect(path.coordinates.map((point) => point[0])).toEqual([170, 179, 181, 190]);
    const expected = haversineMeters([170, 10], [179, 10]) + haversineMeters([179, 10], [181, 10]) + haversineMeters([181, 10], [190, 10]);
    expect(path.length).toBeCloseTo(expected, 3);
  });

  it('uses the routed geometry as-is when nothing needs unwrapping', () => {
    const geometry = equator([0, 1, 2]);
    expect(buildLegPath(geometry).coordinates).toBe(geometry);
  });

  it('accumulates distance per vertex', () => {
    const path = buildLegPath(equator([0, 1, 3]));
    expect(path.cumulative[0]).toBe(0);
    expect(path.cumulative[2]).toBeCloseTo(path.length);
    expect(path.cumulative[1] / path.length).toBeCloseTo(1 / 3, 6);
  });
});

describe('vertexIndexAt', () => {
  const path = buildLegPath(equator([0, 1, 2, 3, 4]));

  it('returns the last vertex at or before the distance', () => {
    expect(vertexIndexAt(path, 0)).toBe(0);
    expect(vertexIndexAt(path, path.cumulative[2])).toBe(2);
    expect(vertexIndexAt(path, path.cumulative[2] + 1)).toBe(2);
  });

  it('never returns the final vertex, so a following one always exists', () => {
    expect(vertexIndexAt(path, path.length)).toBe(3);
    expect(vertexIndexAt(path, path.length * 2)).toBe(3);
  });
});

describe('PartialPath', () => {
  const geometry = equator([0, 10, 20, 30, 40]);
  const longitudes = (partial: PartialPath) => partial.coordinates.map((point) => Number(point[0].toFixed(6)));

  it('ends at the interpolated tip and follows progress forwards and backwards', () => {
    const partial = new PartialPath();
    partial.reset(buildLegPath(geometry));
    partial.update(0.375);
    expect(longitudes(partial)).toEqual([0, 10, 15]);
    partial.update(0.875);
    expect(longitudes(partial)).toEqual([0, 10, 20, 30, 35]);
    partial.update(0.125);
    expect(longitudes(partial)).toEqual([0, 5]);
    partial.update(1);
    expect(longitudes(partial)).toEqual([0, 10, 20, 30, 40]);
  });

  it('keeps only the vertices from the window start on', () => {
    const partial = new PartialPath();
    partial.reset(buildLegPath(geometry));
    partial.update(0.875, null, 2);
    expect(longitudes(partial)).toEqual([20, 30, 35]);
    partial.update(0.875, null, 0);
    expect(longitudes(partial)).toEqual([0, 10, 20, 30, 35]);
    partial.update(0.3, null, 3);
    expect(longitudes(partial)).toEqual([10, 12]);
  });

  it('ends at the given tip, unwrapped next to the path', () => {
    const partial = new PartialPath();
    partial.reset(buildLegPath([[170, 0], [179, 0], [-170, 0]]));
    partial.update(0.9, [-175, 1]);
    expect(partial.coordinates[partial.coordinates.length - 1]).toEqual([185, 1]);
  });

  it('is empty for a leg without a drawable path', () => {
    const partial = new PartialPath();
    partial.reset(buildLegPath([]));
    partial.update(0.5);
    expect(partial.coordinates).toEqual([]);
    partial.reset(null);
    partial.update(0.5);
    expect(partial.coordinates).toEqual([]);
  });

  it('starts over when another leg is drawn', () => {
    const partial = new PartialPath();
    partial.reset(buildLegPath(geometry));
    partial.update(0.875);
    partial.reset(buildLegPath(equator([100, 110, 120])));
    partial.update(0.75);
    expect(longitudes(partial)).toEqual([100, 110, 115]);
  });
});

describe('chunkSizeFor', () => {
  it('never splits short legs and caps how many pieces a long leg is cut into', () => {
    expect(chunkSizeFor(200)).toBeGreaterThanOrEqual(200);
    expect(Math.ceil(100_000 / chunkSizeFor(100_000))).toBeLessThanOrEqual(48);
  });
});
