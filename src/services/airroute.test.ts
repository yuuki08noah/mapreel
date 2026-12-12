import { describe, expect, it } from 'vitest';
import type { LngLat } from '../core/types';
import { distanceMeters } from '../core/geo';
import { flightPath } from './airroute';
import { AVOIDED_AIRSPACE } from './avoidedAirspace';
import { flightArcPath, wrapLongitude } from './geometry';

const SEOUL: LngLat = [126.978, 37.5665];
const INCHEON: LngLat = [126.4505, 37.4602];
const BUSAN: LngLat = [129.0756, 35.1796];
const JEJU: LngLat = [126.5312, 33.4996];
const VLADIVOSTOK: LngLat = [131.8869, 43.1155];
const SAPPORO: LngLat = [141.3545, 43.0621];
const BEIJING: LngLat = [116.4074, 39.9042];
const SHENYANG: LngLat = [123.4315, 41.8057];
const TOKYO: LngLat = [139.6917, 35.6895];
const LOS_ANGELES: LngLat = [-118.2437, 34.0522];
const PYONGYANG: LngLat = [125.7625, 39.0392];
const DANDONG: LngLat = [124.3545, 40.0002];
const PARIS: LngLat = [2.3522, 48.8566];
const DUBAI: LngLat = [55.2708, 25.2048];
const ISTANBUL: LngLat = [28.9784, 41.0082];
const MOSCOW: LngLat = [37.6173, 55.7558];
const FRANKFURT: LngLat = [8.6821, 50.1109];
const DELHI: LngLat = [77.1025, 28.7041];
const WARSAW: LngLat = [21.0122, 52.2297];
const LONDON: LngLat = [-0.1276, 51.5072];
const NEW_YORK: LngLat = [-74.006, 40.7128];

interface Sample {
  point: LngLat;
  airspace: string | null;
  kmFromStart: number;
}

function ringContains(ring: readonly number[], longitude: number, latitude: number): boolean {
  let inside = false;
  for (let index = 0, previous = ring.length - 2; index < ring.length; previous = index, index += 2) {
    const ax = ring[index];
    const ay = ring[index + 1];
    const bx = ring[previous];
    const by = ring[previous + 1];
    if (ay > latitude !== by > latitude && longitude < ax + ((latitude - ay) * (bx - ax)) / (by - ay)) inside = !inside;
  }
  return inside;
}

function airspaceAt([longitude, latitude]: LngLat): string | null {
  const wrapped = wrapLongitude(longitude);
  return AVOIDED_AIRSPACE.find((airspace) => airspace.rings.some((ring) => ringContains(ring, wrapped, latitude)))?.name ?? null;
}

/** The path sampled at most 5 km apart, straight between its points. */
function samplePath(path: LngLat[]): Sample[] {
  const samples: Sample[] = [{ point: path[0], airspace: airspaceAt(path[0]), kmFromStart: 0 }];
  let kmFromStart = 0;
  for (let index = 1; index < path.length; index++) {
    const [startLongitude, startLatitude] = path[index - 1];
    const [endLongitude, endLatitude] = path[index];
    const km = distanceMeters(path[index - 1], path[index]) / 1000;
    const steps = Math.max(1, Math.ceil(km / 5));
    for (let step = 1; step <= steps; step++) {
      const point: LngLat = [startLongitude + ((endLongitude - startLongitude) * step) / steps, startLatitude + ((endLatitude - startLatitude) * step) / steps];
      samples.push({ point, airspace: airspaceAt(point), kmFromStart: kmFromStart + (km * step) / steps });
    }
    kmFromStart += km;
  }
  return samples;
}

/** Avoided airspace the path runs through, leaving out the stretch next to an endpoint that lies in that airspace. */
function airspaceCrossed(path: LngLat[]): string[] {
  const samples = samplePath(path);
  let first = 0;
  while (first < samples.length && samples[first].airspace !== null && samples[first].airspace === samples[0].airspace) first++;
  let last = samples.length - 1;
  while (last >= first && samples[last].airspace !== null && samples[last].airspace === samples[samples.length - 1].airspace) last--;
  return [...new Set(samples.slice(first, last + 1).flatMap((sample) => (sample.airspace ? [sample.airspace] : [])))];
}

function expectExactEndpoints(path: LngLat[], from: LngLat, to: LngLat): void {
  expect(path[0]).toEqual(from);
  const last = path[path.length - 1];
  expect(last[1]).toBe(to[1]);
  expect(wrapLongitude(last[0])).toBeCloseTo(to[0], 9);
  for (let index = 1; index < path.length; index++) expect(Math.abs(path[index][0] - path[index - 1][0])).toBeLessThan(5);
}

describe('flightPath', () => {
  it('keeps the current arc for flights nowhere near avoided airspace', () => {
    for (const [from, to] of [[SEOUL, TOKYO], [JEJU, SEOUL], [TOKYO, LOS_ANGELES], [LONDON, NEW_YORK]] as const) {
      expect(flightPath(from, to)).toEqual(flightArcPath(from, to));
    }
  });

  it.each([
    ['Incheon', 'Vladivostok', INCHEON, VLADIVOSTOK],
    ['Seoul', 'Vladivostok', SEOUL, VLADIVOSTOK],
    ['Seoul', 'Sapporo', SEOUL, SAPPORO],
    ['Seoul', 'Beijing', SEOUL, BEIJING],
    ['Seoul', 'Shenyang', SEOUL, SHENYANG],
    ['Busan', 'Vladivostok', BUSAN, VLADIVOSTOK],
    ['Seoul', 'Tokyo', SEOUL, TOKYO],
    ['Jeju', 'Seoul', JEJU, SEOUL],
  ])('flies %s to %s without crossing North Korea', (_from, _to, from, to) => {
    for (const [start, end] of [[from, to], [to, from]]) {
      const path = flightPath(start, end);
      expectExactEndpoints(path, start, end);
      expect(samplePath(path).filter((sample) => sample.airspace !== null)).toEqual([]);
    }
  });

  it('leaves Korea for Vladivostok and Sapporo over the East Sea', () => {
    for (const to of [VLADIVOSTOK, SAPPORO]) {
      for (const sample of samplePath(flightPath(SEOUL, to))) {
        if (sample.point[1] > 38.6 && sample.point[1] < 41.5) expect(sample.point[0]).toBeGreaterThan(128.6);
      }
    }
  });

  it('leaves Korea for Beijing and Shenyang over the Yellow Sea, round the south-west of North Korea', () => {
    for (const to of [BEIJING, SHENYANG]) {
      for (const sample of samplePath(flightPath(SEOUL, to))) {
        if (sample.point[1] > 37.9) expect(sample.point[0]).toBeLessThan(124.6);
      }
    }
  });

  it.each([
    ['Paris', 'Dubai', PARIS, DUBAI],
    ['Istanbul', 'Moscow', ISTANBUL, MOSCOW],
    ['Frankfurt', 'Delhi', FRANKFURT, DELHI],
    ['Warsaw', 'Dubai', WARSAW, DUBAI],
    ['Seoul', 'London', SEOUL, LONDON],
  ])('flies %s to %s round every avoided airspace', (_from, _to, from, to) => {
    for (const [start, end] of [[from, to], [to, from]]) {
      const path = flightPath(start, end);
      expectExactEndpoints(path, start, end);
      expect(samplePath(path).filter((sample) => sample.airspace !== null)).toEqual([]);
    }
  });

  it('never crosses avoided airspace between any two cities outside it', () => {
    const cities = [SEOUL, BUSAN, BEIJING, SHENYANG, VLADIVOSTOK, TOKYO, ISTANBUL, MOSCOW, PARIS, WARSAW, DUBAI, DELHI];
    const crossings: string[] = [];
    for (const from of cities) {
      for (const to of cities) {
        if (from === to) continue;
        const crossed = samplePath(flightPath(from, to)).find((sample) => sample.airspace !== null);
        if (crossed) crossings.push(`${from} -> ${to} through ${crossed.airspace}`);
      }
    }
    expect(crossings).toEqual([]);
  });

  it('crosses the antimeridian with continuous longitudes from Tokyo to Los Angeles', () => {
    const path = flightPath(TOKYO, LOS_ANGELES);
    expect(path[path.length - 1][0]).toBeCloseTo(LOS_ANGELES[0] + 360, 9);
    for (let index = 1; index < path.length; index++) expect(Math.abs(path[index][0] - path[index - 1][0])).toBeLessThan(3);
  });

  it('lets a flight from North Korea leave it once, then avoid everything else', () => {
    for (const [from, to] of [[PYONGYANG, BEIJING], [PYONGYANG, VLADIVOSTOK], [BEIJING, PYONGYANG], [PYONGYANG, DUBAI]]) {
      const path = flightPath(from, to);
      expectExactEndpoints(path, from, to);
      expect(airspaceCrossed(path)).toEqual([]);
    }
  });

  it('takes a flight starting in the buffer next to North Korea straight out of it, not across the country', () => {
    for (const [from, to] of [[DANDONG, SEOUL], [SEOUL, DANDONG], [DANDONG, TOKYO]]) {
      const path = flightPath(from, to);
      expectExactEndpoints(path, from, to);
      const samples = samplePath(path);
      const total = samples[samples.length - 1].kmFromStart;
      for (const sample of samples) {
        if (sample.airspace !== null) expect(Math.min(sample.kmFromStart, total - sample.kmFromStart)).toBeLessThan(45);
      }
    }
  });

  it('is deterministic', () => {
    expect(flightPath(SEOUL, SHENYANG)).toEqual(flightPath(SEOUL, SHENYANG));
    expect(flightPath(FRANKFURT, DELHI)).toEqual(flightPath(FRANKFURT, DELHI));
  });

  it('routes typical flights well under a millisecond and detours within a few', () => {
    const typical: Array<[LngLat, LngLat]> = [[SEOUL, TOKYO], [JEJU, SEOUL], [TOKYO, LOS_ANGELES], [LONDON, NEW_YORK], [PARIS, LONDON], [BUSAN, TOKYO]];
    const detours: Array<[LngLat, LngLat]> = [[INCHEON, VLADIVOSTOK], [SEOUL, SHENYANG], [ISTANBUL, MOSCOW], [WARSAW, DUBAI], [FRANKFURT, DELHI], [DANDONG, SEOUL]];
    const time = (legs: Array<[LngLat, LngLat]>, rounds: number): { average: number; worst: number } => {
      let total = 0;
      let worst = 0;
      for (let round = 0; round < rounds; round++) {
        for (const [from, to] of legs) {
          const started = performance.now();
          flightPath(from, to);
          const elapsed = performance.now() - started;
          total += elapsed;
          worst = Math.max(worst, elapsed);
        }
      }
      return { average: total / (rounds * legs.length), worst };
    };
    time([...typical, ...detours], 3);
    expect(time(typical, 20).average).toBeLessThan(1);
    const detourTiming = time(detours, 10);
    expect(detourTiming.average).toBeLessThan(5);
    expect(detourTiming.worst).toBeLessThan(50);
  });
});
