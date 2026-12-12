import type { Feature, FeatureCollection } from 'geojson';
import { describe, expect, it } from 'vitest';
import type { LngLat } from '../core/types';
import { wrapLongitude } from './geometry';
import { stopsFromGeoJson } from './trackStops';

/** A west-to-east track along latitude 37, one vertex every 0.01° (~890 m). */
const eastwardLine = (fromLongitude: number, vertexCount: number): LngLat[] =>
  Array.from({ length: vertexCount }, (_, index): LngLat => [fromLongitude + index * 0.01, 37]);

const line = (coordinates: LngLat[]): Feature => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates } });
const point = (name: string, lngLat: LngLat, time?: string): Feature => ({
  type: 'Feature',
  properties: time ? { name, time } : { name },
  geometry: { type: 'Point', coordinates: lngLat },
});
const collection = (...features: Feature[]): FeatureCollection => ({ type: 'FeatureCollection', features });

/** Deterministic pseudo-random numbers in [0, 1). */
function randomSource(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

/** A wandering track that drifts east, with longitudes wrapped to ±180 the way GPS files store them. */
function wanderingTrack(random: () => number, start: LngLat, vertexCount: number, eastwardDrift: number): LngLat[] {
  const track: LngLat[] = [];
  let [longitude, latitude] = start;
  for (let index = 0; index < vertexCount; index++) {
    track.push([wrapLongitude(longitude), latitude]);
    longitude += (random() - 0.5) * 0.006 + eastwardDrift;
    latitude += (random() - 0.5) * 0.006;
  }
  return track;
}

/** The vertex an exhaustive scan pins a waypoint to: the nearest on a flat map scaled at the waypoint's latitude. */
function nearestVertexByScan(track: LngLat[], waypoint: LngLat): number {
  const longitudeScale = Math.cos((waypoint[1] * Math.PI) / 180);
  let nearest = 0;
  let nearestDistance = Infinity;
  track.forEach(([longitude, latitude], index) => {
    let longitudeOffset = longitude - waypoint[0];
    if (longitudeOffset > 180) longitudeOffset -= 360;
    else if (longitudeOffset < -180) longitudeOffset += 360;
    const distance = (longitudeOffset * longitudeScale) ** 2 + (latitude - waypoint[1]) ** 2;
    if (distance < nearestDistance) {
      nearestDistance = distance;
      nearest = index;
    }
  });
  return nearest;
}

describe('stopsFromGeoJson', () => {
  it('puts an unnamed stop at each end of a track without waypoints', () => {
    const track = eastwardLine(127, 101);
    const { stops, legGeometries } = stopsFromGeoJson(collection(line(track)));
    expect(stops).toEqual([
      { name: '', lngLat: [127, 37], photoIds: [] },
      { name: '', lngLat: track[100], photoIds: [] },
    ]);
    expect(legGeometries).toHaveLength(1);
    expect(legGeometries[0][0]).toEqual(track[0]);
    expect(legGeometries[0][legGeometries[0].length - 1]).toEqual(track[100]);
  });

  it('orders waypoints along the track and cuts the track into the legs between them', () => {
    const track = eastwardLine(127, 101);
    const { stops, legGeometries } = stopsFromGeoJson(
      collection(point('Finish', [128, 37.001]), point('Halfway', [127.5, 37.0005], '2026-05-01T03:00:00Z'), line(track), point('Start', [127, 36.999])),
    );
    expect(stops.map((stop) => stop.name)).toEqual(['Start', 'Halfway', 'Finish']);
    expect(stops[1].takenAt).toBe(Date.parse('2026-05-01T03:00:00Z'));
    expect(legGeometries).toHaveLength(2);
    for (let leg = 0; leg < 2; leg++) {
      expect(legGeometries[leg][0]).toEqual(stops[leg].lngLat);
      expect(legGeometries[leg][legGeometries[leg].length - 1]).toEqual(stops[leg + 1].lngLat);
    }
    expect(legGeometries[0].every((vertex) => vertex[0] <= 127.5 + 1e-9)).toBe(true);
    expect(legGeometries[1].every((vertex) => vertex[0] >= 127.5 - 1e-9)).toBe(true);
  });

  it('keeps the parts of the track that lie beyond the first and last waypoint', () => {
    const track = eastwardLine(127, 101);
    const { stops, legGeometries } = stopsFromGeoJson(collection(line(track), point('Summit', [127.5, 37])));
    expect(stops.map((stop) => stop.name)).toEqual(['', 'Summit', '']);
    expect(legGeometries[0][0]).toEqual(track[0]);
    expect(legGeometries[1][legGeometries[1].length - 1]).toEqual(track[100]);
  });

  it('returns waypoints without a track as stops in file order, with empty legs to be routed', () => {
    const { stops, legGeometries } = stopsFromGeoJson(collection(point('Paris', [2.35, 48.86]), point('Lyon', [4.83, 45.76]), point('Nice', [7.26, 43.7])));
    expect(stops.map((stop) => stop.name)).toEqual(['Paris', 'Lyon', 'Nice']);
    expect(legGeometries).toEqual([[], []]);
  });

  it('joins two tracks into one shared stop where the second starts at the end of the first', () => {
    const { stops, legGeometries } = stopsFromGeoJson(collection(line(eastwardLine(127, 51)), line(eastwardLine(127.5, 51))));
    expect(stops.map((stop) => stop.lngLat[0])).toEqual([127, 127.5, 128]);
    expect(legGeometries).toHaveLength(2);
    expect(legGeometries[1][0]).toEqual(stops[1].lngLat);
  });

  it('leaves an empty leg across a gap between two tracks', () => {
    const { stops, legGeometries } = stopsFromGeoJson(collection(line(eastwardLine(127, 11)), line(eastwardLine(129, 11))));
    expect(stops).toHaveLength(4);
    expect(legGeometries.map((leg) => leg.length > 0)).toEqual([true, false, true]);
  });

  it('treats the segments of one track as a single stretch when GPS logging merely paused', () => {
    const { stops, legGeometries } = stopsFromGeoJson({
      type: 'Feature',
      properties: {},
      geometry: { type: 'MultiLineString', coordinates: [eastwardLine(127, 11), eastwardLine(127.105, 11)] },
    });
    expect(stops).toHaveLength(2);
    expect(legGeometries[0]).toHaveLength(22);
  });

  it('drops elevation and keeps a track continuous across the antimeridian', () => {
    const { stops, legGeometries } = stopsFromGeoJson({
      type: 'LineString',
      coordinates: [[179.8, -16.8, 12], [179.95, -16.8, 15], [-179.9, -16.8, 9], [-179.75, -16.8, 4]],
    });
    expect(stops.map((stop) => stop.lngLat)).toEqual([[179.8, -16.8], [-179.75, -16.8]]);
    const longitudes = legGeometries[0].map((vertex) => vertex[0]);
    expect(longitudes[0]).toBe(179.8);
    expect(longitudes[longitudes.length - 1]).toBeCloseTo(180.25, 9);
    expect(legGeometries[0].every((vertex) => vertex.length === 2)).toBe(true);
  });

  it('caps a dense leg at 3000 points', () => {
    const dense: LngLat[] = Array.from({ length: 50_000 }, (_, index): LngLat => [127 + index * 0.00002, 37 + Math.sin(index / 50) * 0.01]);
    const { legGeometries } = stopsFromGeoJson(collection(line(dense)));
    expect(legGeometries[0].length).toBeLessThanOrEqual(3000);
    expect(legGeometries[0][0]).toEqual(dense[0]);
    expect(legGeometries[0][legGeometries[0].length - 1]).toEqual(dense[dense.length - 1]);
  });

  it('finds nothing in a file with only polygons', () => {
    const result = stopsFromGeoJson({ type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] });
    expect(result).toEqual({ stops: [], legGeometries: [] });
  });

  it.each([
    { shape: 'a track at middle latitudes', start: [127, 36] as LngLat, eastwardDrift: 0.0001 },
    { shape: 'a track that crosses the antimeridian', start: [179.2, -17] as LngLat, eastwardDrift: 0.0002 },
    { shape: 'a track near the pole', start: [20, 79] as LngLat, eastwardDrift: 0.001 },
    { shape: 'a track that stays within one small area', start: [-70.6, -33.4] as LngLat, eastwardDrift: 0 },
  ])('pins waypoints to the same vertices as an exhaustive scan on $shape', ({ start, eastwardDrift }) => {
    const random = randomSource(20260507);
    const track = wanderingTrack(random, start, 20_000, eastwardDrift);
    const waypoints: LngLat[] = [];
    for (let index = 0; index < 300; index++) {
      const [longitude, latitude] = track[Math.floor(random() * track.length)];
      // Most waypoints sit beside the track; every tenth lies far from all of it.
      const reach = index % 10 === 0 ? 30 : 0.04;
      waypoints.push([wrapLongitude(longitude + (random() - 0.5) * reach), Math.max(-89, Math.min(89, latitude + (random() - 0.5) * reach))]);
    }
    const expectedOrder = waypoints
      .map((waypoint, index) => ({ name: `waypoint ${index}`, vertex: nearestVertexByScan(track, waypoint) }))
      .sort((first, second) => first.vertex - second.vertex)
      .map((pinned) => pinned.name);

    const { stops } = stopsFromGeoJson(collection(line(track), ...waypoints.map((waypoint, index) => point(`waypoint ${index}`, waypoint))));
    expect(stops.map((stop) => stop.name).filter((name) => name !== '')).toEqual(expectedOrder);
  });

  it('pins waypoints on a track that runs along a single meridian', () => {
    const track = Array.from({ length: 2000 }, (_, index): LngLat => [10, 45 + index * 0.001]);
    const { stops } = stopsFromGeoJson(collection(point('north', [10.3, 46.5]), point('south', [9.8, 45.4]), point('across the world', [-170, 45.9]), line(track)));
    expect(stops.map((stop) => stop.name)).toEqual(['', 'south', 'across the world', 'north', '']);
  });

  it('refuses a track with more points than it can process smoothly', () => {
    const sharedPosition = [127, 37];
    const oversized = new Array<number[]>(500_001).fill(sharedPosition);
    expect(() => stopsFromGeoJson({ type: 'LineString', coordinates: oversized })).toThrow('This route is too long');
    expect(() => stopsFromGeoJson({ type: 'MultiLineString', coordinates: [oversized.slice(0, 250_001), oversized.slice(0, 250_000)] })).toThrow('This route is too long');
  });

  it('accepts a file at the waypoint limit and refuses one past it', () => {
    const positions = Array.from({ length: 1001 }, (_, index): LngLat => [index * 0.01, 10]);
    expect(stopsFromGeoJson({ type: 'MultiPoint', coordinates: positions.slice(0, 1000) }).stops).toHaveLength(1000);
    expect(() => stopsFromGeoJson({ type: 'MultiPoint', coordinates: positions })).toThrow('too many points');
  });
});
