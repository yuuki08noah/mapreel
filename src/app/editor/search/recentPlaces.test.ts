import { beforeAll, describe, expect, it } from 'vitest';
import { preloadGazetteer, searchLocalPlaces } from '../../../services/gazetteer';
import type { Place } from '../../../services/geocode';
import { RECENT_LIMIT, parseRecentPlaces, recentPlaceIn, withRecentPlace } from './recentPlaces';

const place = (name: string, lng: number): Place => ({ name, label: `${name} · 일본`, lngLat: [lng, 35], countryCode: 'JP', countryName: '일본', kind: 'city' });

describe('withRecentPlace', () => {
  it('puts the newest place first and moves a repeated place instead of listing it twice', () => {
    const recents = withRecentPlace(withRecentPlace([], place('도쿄', 139)), place('오사카', 135));
    expect(recents.map((recent) => recent.name)).toEqual(['오사카', '도쿄']);
    expect(withRecentPlace(recents, place('도쿄', 139)).map((recent) => recent.name)).toEqual(['도쿄', '오사카']);
  });

  it('keeps only the last few', () => {
    let recents: Place[] = [];
    for (let index = 0; index < RECENT_LIMIT + 3; index++) recents = withRecentPlace(recents, place(`장소 ${index}`, index));
    expect(recents).toHaveLength(RECENT_LIMIT);
    expect(recents[0].name).toBe(`장소 ${RECENT_LIMIT + 2}`);
  });

  it('stores what a stop needs and nothing about where the result came from', () => {
    const [stored] = withRecentPlace([], { ...place('도쿄', 139), source: 'remote', importance: 7 });
    expect(stored).toEqual(place('도쿄', 139));
  });
});

describe('parseRecentPlaces', () => {
  it('reads back what was stored', () => {
    const recents = [place('도쿄', 139), place('오사카', 135)];
    expect(parseRecentPlaces(JSON.stringify(recents))).toEqual(recents);
  });

  it('ignores a missing, broken or foreign value', () => {
    expect(parseRecentPlaces(null)).toEqual([]);
    expect(parseRecentPlaces('{not json')).toEqual([]);
    expect(parseRecentPlaces('{"name":"도쿄"}')).toEqual([]);
  });

  it('skips entries that could not become a stop', () => {
    const stored = JSON.stringify([place('도쿄', 139), { name: '좌표 없음', label: '' }, { name: '', label: '', lngLat: [1, 2] }, { name: '숫자 아님', label: '', lngLat: ['a', 2] }, null]);
    expect(parseRecentPlaces(stored).map((recent) => recent.name)).toEqual(['도쿄']);
  });
});

describe('recentPlaceIn', () => {
  beforeAll(() => preloadGazetteer());

  it('names a place the offline index knows in the interface language, both ways', () => {
    const [osaka] = searchLocalPlaces('오사카', 1, 'ko');
    const english = recentPlaceIn(osaka, 'en');
    expect(english.name).toBe('Osaka');
    expect(recentPlaceIn(english, 'ko').name).toBe('오사카');
  });

  it('keeps a place that only shares its name with one the index knows', () => {
    const elsewhere = place('오사카', 0);
    expect(recentPlaceIn(elsewhere, 'en')).toBe(elsewhere);
  });
});
