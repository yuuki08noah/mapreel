import type { FilmSettings } from '../core/types';

const METERS_PER_UNIT: Record<FilmSettings['units'], number> = { km: 1000, mi: 1609.344 };

export function metersToUnits(meters: number, units: FilmSettings['units']): number {
  return meters / METERS_PER_UNIT[units];
}

/** Short trips read better with one decimal; decided from the film total so the layout never changes mid-film. */
export function distanceDecimals(totalInUnits: number): 0 | 1 {
  return totalInUnits < 20 ? 1 : 0;
}

/** Scales a distance to the integer the overlay shows, so callers can skip re-formatting unchanged values. */
export function quantizeDistance(valueInUnits: number, decimals: 0 | 1): number {
  return Math.round(Math.max(0, valueInUnits) * (decimals === 1 ? 10 : 1));
}

/** "12,345" or "8.4" from a value produced by quantizeDistance. */
export function formatQuantizedDistance(quantized: number, decimals: 0 | 1): string {
  const whole = decimals === 1 ? Math.floor(quantized / 10) : quantized;
  const digits = String(whole);
  let grouped = '';
  for (let index = 0; index < digits.length; index++) {
    if (index > 0 && (digits.length - index) % 3 === 0) grouped += ',';
    grouped += digits[index];
  }
  return decimals === 1 ? `${grouped}.${quantized % 10}` : grouped;
}

export function formatDistance(valueInUnits: number, decimals: 0 | 1): string {
  return formatQuantizedDistance(quantizeDistance(valueInUnits, decimals), decimals);
}
