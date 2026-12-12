import type { FilmSettings, TravelMode, Vehicle } from '../../core/types';
import { getLanguage, intlLocale, type Language } from '../../i18n';
import type { IconName } from '../ui';
import { editorMessages } from './messages';

interface Option<T extends string> {
  value: T;
  label: string;
  icon: IconName;
}

const MODE_ICONS: Record<TravelMode, IconName> = {
  flight: 'plane',
  drive: 'car',
  bus: 'bus',
  bike: 'bike',
  walk: 'walk',
  train: 'train',
  sea: 'boat',
  line: 'line',
};

const VEHICLE_ICONS: Record<Vehicle, IconName> = {
  car: 'car',
  bus: 'bus',
  train: 'train',
  plane: 'plane',
  helicopter: 'helicopter',
  balloon: 'balloon',
  boat: 'boat',
  bike: 'bike',
  walker: 'walk',
  none: 'line',
};

function optionsIn<T extends string>(icons: Record<T, IconName>, labels: Record<T, string>): Option<T>[] {
  return (Object.keys(icons) as T[]).map((value) => ({ value, label: labels[value], icon: icons[value] }));
}

/** Built once per language, so pickers get the same arrays on every render. */
export const MODE_OPTIONS: Record<Language, Option<TravelMode>[]> = {
  en: optionsIn(MODE_ICONS, editorMessages.en.modes),
  ko: optionsIn(MODE_ICONS, editorMessages.ko.modes),
};
export const VEHICLE_OPTIONS: Record<Language, Option<Vehicle>[]> = {
  en: optionsIn(VEHICLE_ICONS, editorMessages.en.vehicles),
  ko: optionsIn(VEHICLE_ICONS, editorMessages.ko.vehicles),
};

const REGIONAL_INDICATOR_OFFSET = 0x1f1e6 - 65;

/** Flag emoji for an ISO 3166-1 alpha-2 code, or '' when the code is missing or malformed. */
export function flagEmoji(countryCode: string | undefined): string {
  if (!countryCode || !/^[A-Za-z]{2}$/.test(countryCode)) return '';
  const upper = countryCode.toUpperCase();
  return String.fromCodePoint(upper.charCodeAt(0) + REGIONAL_INDICATOR_OFFSET, upper.charCodeAt(1) + REGIONAL_INDICATOR_OFFSET);
}

const KM_PER_MILE = 1.609344;
interface DistanceFormats {
  wholeNumber: Intl.NumberFormat;
  oneDecimal: Intl.NumberFormat;
}

function distanceFormatsIn(language: Language): DistanceFormats {
  const locale = intlLocale(language);
  return { wholeNumber: new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }), oneDecimal: new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }) };
}

const DISTANCE_FORMATS: Record<Language, DistanceFormats> = { en: distanceFormatsIn('en'), ko: distanceFormatsIn('ko') };

export function formatDistance(kilometers: number, units: FilmSettings['units'], language: Language = getLanguage()): string {
  const value = units === 'mi' ? kilometers / KM_PER_MILE : kilometers;
  const { wholeNumber, oneDecimal } = DISTANCE_FORMATS[language];
  return `${(value < 10 ? oneDecimal : wholeNumber).format(value)}${units}`;
}

export function formatClock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}
