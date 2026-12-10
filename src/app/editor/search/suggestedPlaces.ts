import type { Place } from '../../../services/geocode';

function city(name: string, countryCode: string, countryName: string, lng: number, lat: number): Place {
  return { name, label: `${name} · ${countryName}`, lngLat: [lng, lat], countryCode, countryName, kind: 'city' };
}

/** One-tap starting points shown before anything is typed. */
export const SUGGESTED_PLACES: readonly Place[] = [
  city('서울', 'KR', '대한민국', 126.978, 37.5665),
  city('제주', 'KR', '대한민국', 126.5312, 33.4996),
  city('도쿄', 'JP', '일본', 139.6917, 35.6895),
  city('오사카', 'JP', '일본', 135.5023, 34.6937),
  city('후쿠오카', 'JP', '일본', 130.4017, 33.5902),
  city('방콕', 'TH', '태국', 100.5018, 13.7563),
  city('다낭', 'VN', '베트남', 108.2022, 16.0544),
  city('파리', 'FR', '프랑스', 2.3522, 48.8566),
];
