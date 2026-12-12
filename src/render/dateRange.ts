import type { Stop } from '../core/types';
import { getLanguage, intlLocale, type Language } from '../i18n';

/** Epoch milliseconds of the earliest and latest photo of a film. */
export interface DateRange {
  from: number;
  to: number;
}

/** Span of the capture times of every photo the stops show; null when no photo carries one. */
export function photoDateRange(stops: readonly Stop[], takenAtOf: (photoId: string) => number | undefined): DateRange | null {
  let from = Infinity;
  let to = -Infinity;
  for (const stop of stops) {
    for (const photoId of stop.photoIds) {
      const takenAt = takenAtOf(photoId);
      if (takenAt === undefined || !Number.isFinite(takenAt)) continue;
      if (takenAt < from) from = takenAt;
      if (takenAt > to) to = takenAt;
    }
  }
  return to >= from ? { from, to } : null;
}

function twoDigits(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

const englishDates = new Intl.DateTimeFormat(intlLocale('en'), { year: 'numeric', month: 'short', day: 'numeric' });

/** In the viewer's time zone (EXIF times carry none). Korean: "2026.04.02", "2026.04.02 – 04.21" or "2025.12.28 – 2026.01.03";
 *  English: "Apr 2, 2026", "Apr 2 – 21, 2026" or "Dec 28, 2025 – Jan 3, 2026". */
export function formatDateRange(range: DateRange, language: Language = getLanguage()): string {
  if (language === 'en') return englishDates.formatRange(range.from, range.to);
  const from = new Date(range.from);
  const to = new Date(range.to);
  const fromText = `${from.getFullYear()}.${twoDigits(from.getMonth() + 1)}.${twoDigits(from.getDate())}`;
  const toMonthDay = `${twoDigits(to.getMonth() + 1)}.${twoDigits(to.getDate())}`;
  if (from.getFullYear() !== to.getFullYear()) return `${fromText} – ${to.getFullYear()}.${toMonthDay}`;
  if (from.getMonth() !== to.getMonth() || from.getDate() !== to.getDate()) return `${fromText} – ${toMonthDay}`;
  return fromText;
}
