import { getLanguage, intlLocale, type Language } from '../../i18n';
import { libraryMessages } from './messages';

const MINUTE = 60;
const HOUR = 3600;
const DAY = 86400;

const relativeFormats = new Map<Language, Intl.RelativeTimeFormat>();
const exactFormats = new Map<Language, Intl.DateTimeFormat>();

function relativeFormat(language: Language): Intl.RelativeTimeFormat {
  let format = relativeFormats.get(language);
  if (!format) {
    format = new Intl.RelativeTimeFormat(intlLocale(language), { numeric: 'auto' });
    relativeFormats.set(language, format);
  }
  return format;
}

/** "3 minutes ago", "yesterday", "2 months ago" (or the Korean equivalents). */
export function relativeTime(timestamp: number, now: number = Date.now(), language: Language = getLanguage()): string {
  const seconds = Math.round((timestamp - now) / 1000);
  const elapsed = Math.abs(seconds);
  if (elapsed < 45) return libraryMessages[language].justNow;
  const format = relativeFormat(language);
  if (elapsed < HOUR) return format.format(Math.round(seconds / MINUTE), 'minute');
  if (elapsed < DAY) return format.format(Math.round(seconds / HOUR), 'hour');
  if (elapsed < 30 * DAY) return format.format(Math.round(seconds / DAY), 'day');
  if (elapsed < 365 * DAY) return format.format(Math.round(seconds / (30 * DAY)), 'month');
  return format.format(Math.round(seconds / (365 * DAY)), 'year');
}

/** Full date and time, for the tooltip behind a relative time. */
export function exactTime(timestamp: number, language: Language = getLanguage()): string {
  let format = exactFormats.get(language);
  if (!format) {
    format = new Intl.DateTimeFormat(intlLocale(language), { dateStyle: 'medium', timeStyle: 'short' });
    exactFormats.set(language, format);
  }
  return format.format(timestamp);
}
