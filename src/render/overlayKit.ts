// Drawing vocabulary shared by the overlay and its card designs. Lengths are CSS pixels of the canonical viewport
// (short side 540) unless a name says otherwise; multiply by the overlay scale to draw.
import type { Stop } from '../core/types';
import { getLanguage, messagesFor, type Language } from '../i18n';
import type { Context2D } from './canvasBuffer';
import { distanceDecimals, formatDistance, metersToUnits } from './format';
import { OVERLAY_MESSAGES } from './messages';
import type { OverlayContext } from './overlay';

export const INK = '#ffffff';
export const INK_SOFT = 'rgba(255, 255, 255, 0.84)';
export const INK_MUTED = 'rgba(255, 255, 255, 0.66)';
export const PANEL = 'rgba(13, 16, 24, 0.8)';
export const DIVIDER = 'rgba(255, 255, 255, 0.2)';
export const EDGE_MARGIN = 24;
export const CARD_MARGIN = 48;
export const INVISIBLE = 0.004;

export function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

export function easeOutCubic(progress: number): number {
  const remaining = 1 - progress;
  return 1 - remaining * remaining * remaining;
}

/** Wide frames put things side by side; square and tall ones stack them. */
export function isLandscape(width: number, height: number): boolean {
  return width > height * 1.2;
}

/** Widest of `lines` in the context's current font and letter spacing. */
export function widestLine(ctx: Context2D, lines: readonly string[]): number {
  let widest = 0;
  for (const line of lines) widest = Math.max(widest, ctx.measureText(line).width);
  return widest;
}

/** The frame corner the logo holds while a full-frame card is up: device pixels measured from that corner, margin included. */
export interface LogoZone {
  active: boolean;
  left: boolean;
  top: boolean;
  width: number;
  height: number;
}

/** Room kept between a card and the logo. */
export const LOGO_CLEARANCE = 20;

/**
 * How far to move a card block (device pixels, positive is down) so it clears the logo's corner.
 * 0 when the two do not meet; the block is never pushed past the opposite frame margin.
 */
export function dodgeLogo(o: OverlayContext, zone: LogoZone, blockLeft: number, blockRight: number, blockTop: number, blockBottom: number): number {
  if (!zone.active) return 0;
  const clearance = LOGO_CLEARANCE * o.scale;
  const meetsSideways = zone.left ? blockLeft < zone.width + clearance : blockRight > o.width - zone.width - clearance;
  if (!meetsSideways) return 0;
  const margin = EDGE_MARGIN * o.scale;
  if (zone.top) {
    const overlap = zone.height + clearance - blockTop;
    return overlap <= 0 ? 0 : Math.min(overlap, Math.max(0, o.height - margin - blockBottom));
  }
  const overlap = blockBottom - (o.height - zone.height - clearance);
  return overlap <= 0 ? 0 : -Math.min(overlap, Math.max(0, blockTop - margin));
}

export function ellipsize(ctx: Context2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  const characters = Array.from(text);
  let keep = 0;
  let upper = characters.length;
  while (keep < upper) {
    const middle = (keep + upper + 1) >> 1;
    if (ctx.measureText(`${characters.slice(0, middle).join('')}…`).width <= maxWidth) keep = middle;
    else upper = middle - 1;
  }
  return `${characters.slice(0, keep).join('').trimEnd()}…`;
}

export function wrapText(ctx: Context2D, text: string, maxWidth: number): { lines: string[]; brokeWord: boolean } {
  const lines: string[] = [];
  let brokeWord = false;
  let line = '';
  for (const word of text.trim().split(/\s+/)) {
    const candidate = line ? `${line} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) {
      line = candidate;
      continue;
    }
    if (line) lines.push(line);
    line = word;
    while (ctx.measureText(line).width > maxWidth) {
      const characters = Array.from(line);
      if (characters.length <= 1) break;
      brokeWord = true;
      let count = characters.length - 1;
      while (count > 1 && ctx.measureText(characters.slice(0, count).join('')).width > maxWidth) count--;
      lines.push(characters.slice(0, count).join(''));
      line = characters.slice(count).join('');
    }
  }
  if (line) lines.push(line);
  return { lines, brokeWord };
}

/** Wraps to at most `maxLines`, ending the last kept line with an ellipsis when text was cut. Expects ctx.font set. */
export function wrapClamped(ctx: Context2D, text: string, maxWidth: number, maxLines: number): string[] {
  const { lines } = wrapText(ctx, text, maxWidth);
  if (lines.length <= maxLines) return lines;
  lines.length = maxLines;
  lines[maxLines - 1] = ellipsize(ctx, `${lines[maxLines - 1]}…`, maxWidth);
  return lines;
}

export interface FittedText {
  font: string;
  /** Device pixels. */
  size: number;
  letterSpacing: string;
  lines: string[];
}

/**
 * Largest of `sizes` (CSS pixels, descending) at which `text` wraps into `maxLines` without splitting a word;
 * at the smallest size it is cut with an ellipsis instead. `tracking` is letter spacing in em.
 */
export function fitText(
  ctx: Context2D,
  text: string,
  maxWidth: number,
  maxLines: number,
  sizes: readonly number[],
  scale: number,
  tracking: number,
  fontAt: (sizeInPixels: number) => string,
): FittedText {
  const fitted: FittedText = { font: '', size: 0, letterSpacing: '0px', lines: [] };
  for (let attempt = 0; attempt < sizes.length && text; attempt++) {
    fitted.size = sizes[attempt] * scale;
    fitted.font = fontAt(fitted.size);
    fitted.letterSpacing = `${(tracking * fitted.size).toFixed(2)}px`;
    ctx.font = fitted.font;
    ctx.letterSpacing = fitted.letterSpacing;
    const wrapped = wrapText(ctx, text, maxWidth);
    fitted.lines = wrapped.lines;
    if (fitted.lines.length <= maxLines && !wrapped.brokeWord) break;
  }
  if (fitted.lines.length > maxLines) {
    fitted.lines.length = maxLines;
    fitted.lines[maxLines - 1] = ellipsize(ctx, `${fitted.lines[maxLines - 1]}…`, maxWidth);
  }
  ctx.letterSpacing = '0px';
  return fitted;
}

function countCountries(stops: readonly Stop[]): number {
  let count = 0;
  for (let index = 0; index < stops.length; index++) {
    const code = stops[index].countryCode;
    if (!code) continue;
    let seenBefore = false;
    for (let earlier = 0; earlier < index && !seenBefore; earlier++) seenBefore = stops[earlier].countryCode === code;
    if (!seenBefore) count++;
  }
  return count;
}

/** What a recap layout was built from; a layout stays valid while none of it changed. */
export interface RecapSource {
  title: string;
  totalDistance: number;
  units: OverlayContext['film']['settings']['units'];
  stops: readonly Stop[];
  language: Language;
}

export function recapTitle(o: OverlayContext): string {
  return o.film.settings.title || o.film.name;
}

export function sameRecap(source: RecapSource, o: OverlayContext): boolean {
  return source.stops === o.film.stops
    && source.totalDistance === o.timeline.totalDistance
    && source.units === o.film.settings.units
    && source.title === recapTitle(o)
    && source.language === getLanguage();
}

export function recapSource(o: OverlayContext): RecapSource {
  return { title: recapTitle(o), totalDistance: o.timeline.totalDistance, units: o.film.settings.units, stops: o.film.stops, language: getLanguage() };
}

export interface RecapFigure {
  value: string;
  suffix: string;
  label: string;
}

/** The trip in numbers: distance, places, and countries when any stop knows its country. */
export function recapFigures(o: OverlayContext): RecapFigure[] {
  const { units } = o.film.settings;
  const labels = messagesFor(OVERLAY_MESSAGES);
  const totalInUnits = metersToUnits(o.timeline.totalDistance, units);
  const figures: RecapFigure[] = [
    { value: formatDistance(totalInUnits, distanceDecimals(totalInUnits)), suffix: units, label: labels.distance },
    { value: String(o.film.stops.length), suffix: '', label: labels.stops },
  ];
  const countryCount = countCountries(o.film.stops);
  if (countryCount > 0) figures.push({ value: String(countryCount), suffix: '', label: labels.countries });
  return figures;
}
