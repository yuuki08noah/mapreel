const formatter = new Intl.RelativeTimeFormat('ko', { numeric: 'auto' });

const MINUTE = 60;
const HOUR = 3600;
const DAY = 86400;

/** "3분 전", "어제", "2개월 전". */
export function relativeTime(timestamp: number, now: number = Date.now()): string {
  const seconds = Math.round((timestamp - now) / 1000);
  const elapsed = Math.abs(seconds);
  if (elapsed < 45) return '방금 전';
  if (elapsed < HOUR) return formatter.format(Math.round(seconds / MINUTE), 'minute');
  if (elapsed < DAY) return formatter.format(Math.round(seconds / HOUR), 'hour');
  if (elapsed < 30 * DAY) return formatter.format(Math.round(seconds / DAY), 'day');
  if (elapsed < 365 * DAY) return formatter.format(Math.round(seconds / (30 * DAY)), 'month');
  return formatter.format(Math.round(seconds / (365 * DAY)), 'year');
}
