import { getLanguage, type Language } from '../../i18n';
import { panelMessages } from './messages';

/** 75.4 -> '1:15', 3725 -> '1:02:05'. */
export function formatClock(totalSeconds: number): string {
  const wholeSeconds = Math.max(0, Math.round(totalSeconds));
  const hours = Math.floor(wholeSeconds / 3600);
  const minutes = Math.floor((wholeSeconds % 3600) / 60);
  const paddedSeconds = String(wholeSeconds % 60).padStart(2, '0');
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${paddedSeconds}` : `${minutes}:${paddedSeconds}`;
}

/** Remaining-time phrase for a progress readout: 'About 1 min 20s left'. */
export function formatRemaining(seconds: number, language: Language = getLanguage()): string {
  const copy = panelMessages[language];
  const wholeSeconds = Math.round(seconds);
  if (wholeSeconds < 1) return copy.almostDone;
  if (wholeSeconds < 60) return copy.secondsLeft(wholeSeconds);
  const minutes = Math.floor(wholeSeconds / 60);
  const restSeconds = wholeSeconds % 60;
  return restSeconds === 0 ? copy.minutesLeft(minutes) : copy.minutesSecondsLeft(minutes, restSeconds);
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(bytes >= 1e8 ? 0 : 1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1e3))} KB`;
}

const UNSAFE_FILE_NAME_CHARACTERS = /[\u0000-\u001f\u007f<>:"/\\|?*]+/g;
const MAX_FILE_NAME_LENGTH = 120;

/** Makes a film name safe as a download file name on Windows, macOS and Linux (without extension). */
export function sanitizeFileName(name: string, fallback = 'mapreel'): string {
  const cleaned = name
    .replace(UNSAFE_FILE_NAME_CHARACTERS, '-')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.-]+|[\s.-]+$/g, '')
    .slice(0, MAX_FILE_NAME_LENGTH)
    .trimEnd();
  return cleaned === '' ? fallback : cleaned;
}
