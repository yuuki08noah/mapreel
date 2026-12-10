import type { FilmSettings, TravelMode, Vehicle } from '../../core/types';
import type { IconName } from '../ui';

export const MODE_OPTIONS: { value: TravelMode; label: string; icon: IconName }[] = [
  { value: 'flight', label: '비행기', icon: 'plane' },
  { value: 'drive', label: '자동차', icon: 'car' },
  { value: 'bike', label: '자전거', icon: 'bike' },
  { value: 'walk', label: '도보', icon: 'walk' },
  { value: 'train', label: '기차', icon: 'train' },
  { value: 'sea', label: '배', icon: 'boat' },
  { value: 'line', label: '직선', icon: 'line' },
];

export const VEHICLE_OPTIONS: { value: Vehicle; label: string }[] = [
  { value: 'none', label: '표시 안 함' },
  { value: 'plane', label: '비행기' },
  { value: 'helicopter', label: '헬리콥터' },
  { value: 'balloon', label: '열기구' },
  { value: 'car', label: '자동차' },
  { value: 'bus', label: '버스' },
  { value: 'train', label: '기차' },
  { value: 'bike', label: '자전거' },
  { value: 'walker', label: '걷는 사람' },
  { value: 'boat', label: '배' },
];

const REGIONAL_INDICATOR_OFFSET = 0x1f1e6 - 65;

/** Flag emoji for an ISO 3166-1 alpha-2 code, or '' when the code is missing or malformed. */
export function flagEmoji(countryCode: string | undefined): string {
  if (!countryCode || !/^[A-Za-z]{2}$/.test(countryCode)) return '';
  const upper = countryCode.toUpperCase();
  return String.fromCodePoint(upper.charCodeAt(0) + REGIONAL_INDICATOR_OFFSET, upper.charCodeAt(1) + REGIONAL_INDICATOR_OFFSET);
}

const KM_PER_MILE = 1.609344;
const wholeNumber = new Intl.NumberFormat('ko', { maximumFractionDigits: 0 });
const oneDecimal = new Intl.NumberFormat('ko', { maximumFractionDigits: 1 });

export function formatDistance(kilometers: number, units: FilmSettings['units']): string {
  const value = units === 'mi' ? kilometers / KM_PER_MILE : kilometers;
  return `${(value < 10 ? oneDecimal : wholeNumber).format(value)}${units}`;
}

export function formatClock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

/** Services throw user-facing Korean messages; anything else (parser internals, stubs) gets the generic text. */
export function userMessage(error: unknown, fallback: string): string {
  return error instanceof Error && /[가-힣]/.test(error.message) ? error.message : fallback;
}
