import { describe, expect, it } from 'vitest';
import type { LngLat } from '../core/types';
import { clusterPhotos, type LocatedPhoto } from './photoClusters';

const GYEONGBOKGUNG: LngLat = [126.977, 37.5796];
const GWANGHWAMUN: LngLat = [126.9769, 37.576];
const GANGNAM: LngLat = [127.0276, 37.4979];
const BUSAN: LngLat = [129.0756, 35.1796];
const HOUR = 3_600_000;

const photo = (id: string, lngLat: LngLat, takenAt?: number): LocatedPhoto => ({ id, lngLat, takenAt });

describe('clusterPhotos', () => {
  it('orders photos by capture time before grouping, whatever order the files came in', () => {
    const clusters = clusterPhotos([
      photo('busan', BUSAN, 5 * HOUR),
      photo('palace-2', GWANGHWAMUN, 2 * HOUR),
      photo('gangnam', GANGNAM, 3 * HOUR),
      photo('palace-1', GYEONGBOKGUNG, 1 * HOUR),
    ]);
    expect(clusters.map((cluster) => cluster.photoIds)).toEqual([['palace-1', 'palace-2'], ['gangnam'], ['busan']]);
    expect(clusters.map((cluster) => cluster.takenAt)).toEqual([1 * HOUR, 3 * HOUR, 5 * HOUR]);
  });

  it('places a stop at the mean position of its photos', () => {
    const [cluster] = clusterPhotos([photo('a', GYEONGBOKGUNG, 1), photo('b', GWANGHWAMUN, 2)]);
    expect(cluster.lngLat[0]).toBeCloseTo((GYEONGBOKGUNG[0] + GWANGHWAMUN[0]) / 2, 9);
    expect(cluster.lngLat[1]).toBeCloseTo((GYEONGBOKGUNG[1] + GWANGHWAMUN[1]) / 2, 9);
  });

  it('starts a new stop when the trip returns to an earlier place', () => {
    const clusters = clusterPhotos([
      photo('morning', GYEONGBOKGUNG, 1 * HOUR),
      photo('lunch', GANGNAM, 4 * HOUR),
      photo('evening', GYEONGBOKGUNG, 8 * HOUR),
    ]);
    expect(clusters.map((cluster) => cluster.photoIds)).toEqual([['morning'], ['lunch'], ['evening']]);
  });

  it('splits a long walk instead of chaining it into one stop', () => {
    const walk = Array.from({ length: 21 }, (_, index) => photo(`step-${index}`, [127 + index * 0.003, 37.5], index));
    const clusters = clusterPhotos(walk);
    expect(clusters.length).toBeGreaterThan(2);
    expect(clusters.flatMap((cluster) => cluster.photoIds)).toEqual(walk.map((step) => step.id));
  });

  it('respects the radius it is given', () => {
    const photos = [photo('a', GYEONGBOKGUNG, 1), photo('b', GANGNAM, 2)];
    expect(clusterPhotos(photos, 1000)).toHaveLength(2);
    expect(clusterPhotos(photos, 20_000)).toHaveLength(1);
  });

  it('puts photos without a capture time last, in the order given', () => {
    const clusters = clusterPhotos([photo('untimed-busan', BUSAN), photo('timed', GANGNAM, HOUR), photo('untimed-palace', GYEONGBOKGUNG)]);
    expect(clusters.map((cluster) => cluster.photoIds)).toEqual([['timed'], ['untimed-busan'], ['untimed-palace']]);
  });

  it('averages correctly across the antimeridian', () => {
    const [cluster] = clusterPhotos([photo('west', [179.999, -16.8], 1), photo('east', [-179.999, -16.8], 2)]);
    expect(Math.abs(cluster.lngLat[0])).toBeCloseTo(180, 6);
  });
});
