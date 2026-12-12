import type { LngLat } from '../../../core/types';
import type { Language } from '../../../i18n';
import type { Place } from '../../../services/geocode';
import { searchMessages, type SuggestedCity } from './messages';

const SUGGESTED_CITIES: readonly { id: SuggestedCity; countryCode: string; lngLat: LngLat }[] = [
  { id: 'seoul', countryCode: 'KR', lngLat: [126.978, 37.5665] },
  { id: 'jeju', countryCode: 'KR', lngLat: [126.5312, 33.4996] },
  { id: 'tokyo', countryCode: 'JP', lngLat: [139.6917, 35.6895] },
  { id: 'osaka', countryCode: 'JP', lngLat: [135.5023, 34.6937] },
  { id: 'fukuoka', countryCode: 'JP', lngLat: [130.4017, 33.5902] },
  { id: 'bangkok', countryCode: 'TH', lngLat: [100.5018, 13.7563] },
  { id: 'danang', countryCode: 'VN', lngLat: [108.2022, 16.0544] },
  { id: 'paris', countryCode: 'FR', lngLat: [2.3522, 48.8566] },
];

function suggestedPlacesIn(language: Language): readonly Place[] {
  const names = searchMessages[language].suggestedCities;
  return SUGGESTED_CITIES.map(({ id, countryCode, lngLat }) => {
    const { name, country } = names[id];
    return { name, label: `${name} · ${country}`, lngLat, countryCode, countryName: country, kind: 'city' };
  });
}

/** One-tap starting points shown before anything is typed, named in each interface language. */
export const SUGGESTED_PLACES: Record<Language, readonly Place[]> = { en: suggestedPlacesIn('en'), ko: suggestedPlacesIn('ko') };
