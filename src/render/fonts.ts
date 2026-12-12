import type { Film, FontId } from '../core/types';
import { messagesFor } from '../i18n';
import { attributionFor } from '../map/attribution';
import { OVERLAY_MESSAGES } from './messages';

// @font-face rules are fetched per face on first use; Noto Sans KR alone is ~90 KB of CSS.
const FONT_STYLESHEETS: Record<FontId, () => Promise<unknown>> = {
  'Inter': () => import('@fontsource-variable/inter'),
  'Space Grotesk': () => import('@fontsource-variable/space-grotesk'),
  'Fraunces': () => import('@fontsource-variable/fraunces'),
  'JetBrains Mono': () => import('@fontsource-variable/jetbrains-mono'),
  'Noto Sans KR': () => import('@fontsource-variable/noto-sans-kr'),
};

/** Every stack falls back to Noto Sans KR so Hangul renders whichever display face is chosen. */
const OVERLAY_FONT_FAMILY: Record<FontId, string> = {
  'Inter': "'Inter Variable', 'Noto Sans KR Variable', system-ui, sans-serif",
  'Space Grotesk': "'Space Grotesk Variable', 'Noto Sans KR Variable', system-ui, sans-serif",
  'Fraunces': "'Fraunces Variable', 'Noto Sans KR Variable', Georgia, serif",
  'JetBrains Mono': "'JetBrains Mono Variable', 'Noto Sans KR Variable', ui-monospace, monospace",
  'Noto Sans KR': "'Noto Sans KR Variable', 'Inter Variable', system-ui, sans-serif",
};

export const FLAG_FONT_FAMILY = "'Apple Color Emoji', 'Segoe UI Emoji', 'Noto Color Emoji', sans-serif";

const OVERLAY_FONT_WEIGHTS = [400, 500, 600, 700, 800] as const;

export function overlayFont(font: FontId, weight: number, sizeInPixels: number): string {
  return `${weight} ${sizeInPixels.toFixed(2)}px ${OVERLAY_FONT_FAMILY[font]}`;
}

let fontEpoch = 0;
if (typeof document !== 'undefined') {
  document.fonts.addEventListener('loadingdone', () => { fontEpoch += 1; });
}

/** Increments whenever a web font finishes loading; cached text measurements taken before are stale. */
export function currentFontEpoch(): number {
  return fontEpoch;
}

function filmText(film: Film): string {
  const { title, subtitle } = film.settings;
  // The bold card sets the title and kicker in capitals; the postcard adds dates and a "from → to" line.
  // Labels the overlay draws itself are listed so their glyph subsets are loaded before the first frame.
  const parts = [film.name, title, subtitle, film.name.toUpperCase(), title.toUpperCase(), subtitle.toUpperCase(), '0123456789,./ kmi…–→', attributionFor(film), ...Object.values(messagesFor(OVERLAY_MESSAGES))];
  for (const stop of film.stops) {
    parts.push(stop.name);
    if (stop.caption) parts.push(stop.caption);
  }
  return parts.join('');
}

/** Loads every font file (including the unicode-range subsets) the overlay needs to draw this film. */
export async function loadOverlayFonts(film: Film): Promise<void> {
  const text = filmText(film);
  try {
    await Promise.all([FONT_STYLESHEETS[film.settings.font](), FONT_STYLESHEETS['Noto Sans KR']()]);
    await Promise.all(OVERLAY_FONT_WEIGHTS.map((weight) => document.fonts.load(overlayFont(film.settings.font, weight, 24), text)));
  } catch (error) {
    console.warn('Overlay fonts failed to load; falling back to system fonts.', error);
  }
}
