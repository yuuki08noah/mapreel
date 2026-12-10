// OWNER: render agent. Canvas-2D overlay drawn on top of the map, identical in preview and export.
import type { Film, FontId, Stop } from '../core/types';
import type { FrameState, Segment, Timeline } from '../core/timeline';
import { createBuffer, type BufferCanvas, type Context2D } from './canvasBuffer';
import { FLAG_FONT_FAMILY, OVERLAY_LABELS, currentFontEpoch, overlayFont } from './fonts';
import { distanceDecimals, formatDistance, formatQuantizedDistance, metersToUnits, quantizeDistance } from './format';

export { drawTiltShift } from './tiltShift';

export interface OverlayContext {
  film: Film;
  timeline: Timeline;
  frame: FrameState;
  /** Output size in device pixels. */
  width: number;
  height: number;
  /** device pixels per CSS pixel of the design grid (export: width / viewport css width). */
  scale: number;
  /** Decoded photo thumbnails by id (already loaded; drawing must not await). */
  photos: Map<string, ImageBitmap>;
}

// All lengths below are CSS pixels of the canonical viewport (short side 540); multiply by `scale` to draw.
const INK = '#ffffff';
const INK_SOFT = 'rgba(255, 255, 255, 0.84)';
const INK_MUTED = 'rgba(255, 255, 255, 0.66)';
const PANEL = 'rgba(13, 16, 24, 0.8)';
const DIVIDER = 'rgba(255, 255, 255, 0.2)';
const EDGE_MARGIN = 24;
const CARD_MARGIN = 48;
const INVISIBLE = 0.004;

const TITLE_SIZES = [56, 48, 40, 34, 28];
const MAX_TITLE_LINES = 3;
const SUBTITLE_SIZE = 19;
const RULE_WIDTH = 40;
const RULE_HEIGHT = 3;

const CAPTION_ENTER_SECONDS = 0.5;
const CAPTION_EXIT_SECONDS = 0.6;
const CAPTION_SLIDE = 18;
const CAPTION_NAME_SIZE = 20;
const CAPTION_NOTE_SIZE = 13.5;
const CAPTION_FLAG_SIZE = 22;
const CAPTION_PADDING_X = 16;
const CAPTION_GAP = 10;

const STATS_VALUE_SIZE = 24;
const STATS_SMALL_SIZE = 12;
const STATS_PADDING_X = 14;

const PHOTO_ENTER_SECONDS = 0.45;
const PHOTO_EXIT_SECONDS = 0.3;
const PHOTO_BORDER = 8;
const PHOTO_SHADOW_BLUR = 28;
const PHOTO_SHADOW_OFFSET = 10;
/** The shadow sprite holds no detail, so it is kept at a quarter of the drawn size. */
const PHOTO_SHADOW_DOWNSCALE = 4;
/** Card placement as fractions of the frame: beside the route in landscape, above it otherwise. */
const PHOTO_BOX_LANDSCAPE = { centerX: 0.73, centerY: 0.46, width: 0.4, height: 0.62 };
const PHOTO_BOX_STACKED = { centerX: 0.5, centerY: 0.29, width: 0.74, height: 0.4 };

const OUTRO_VALUE_SIZE = 40;
const OUTRO_MIN_VALUE_SIZE = 22;
const OUTRO_LABEL_SIZE = 13;
const OUTRO_TITLE_SIZE = 20;
const OUTRO_COLUMN_GAP = 44;
const OUTRO_MIN_COLUMN_WIDTH = 60;

interface TabularFont {
  font: string;
  /** Advance per ASCII code with every digit widened to the widest one, so changing numbers never shift. */
  advances: Float32Array;
}

interface IntroLayout {
  title: string;
  subtitle: string;
  titleFont: string;
  titleSize: number;
  titleLetterSpacing: string;
  titleLines: string[];
  subtitleFont: string;
  subtitleText: string;
  blockHeight: number;
}

interface CaptionLayout {
  name: string;
  note: string;
  countryCode: string;
  maxWidth: number;
  flag: string;
  flagFont: string;
  nameFont: string;
  nameText: string;
  noteFont: string;
  noteText: string;
  height: number;
  textX: number;
  /** Rounded panel with its top-left corner at the origin. */
  panel: Path2D;
}

interface StatsLayout {
  totalDistance: number;
  units: Film['settings']['units'];
  stopCount: number;
  decimals: 0 | 1;
  value: TabularFont;
  counter: TabularFont;
  smallFont: string;
  panel: Path2D;
  panelWidth: number;
  textRight: number;
  valueRight: number;
  labelRight: number;
  counterBaseline: number;
  valueBaseline: number;
}

interface OutroColumn {
  value: string;
  suffix: string;
  label: string;
  /** Left edge of the value, of its suffix and of the divider before the column, and the column centre; relative to the row's left edge. */
  valueX: number;
  suffixX: number;
  dividerX: number;
  centerX: number;
}

interface OutroLayout {
  title: string;
  totalDistance: number;
  units: Film['settings']['units'];
  stopCount: number;
  countryCount: number;
  titleFont: string;
  titleText: string;
  valueFont: string;
  valueSize: number;
  suffixFont: string;
  labelFont: string;
  columns: OutroColumn[];
  rowWidth: number;
  rowHeight: number;
  blockHeight: number;
}

interface PhotoShadow {
  cardWidth: number;
  cardHeight: number;
  canvas: BufferCanvas;
  /** Device pixels the sprite extends past every card edge. */
  spread: number;
}

interface OverlayCache {
  width: number;
  height: number;
  scale: number;
  font: FontId;
  fontEpoch: number;
  timeline: Timeline | null;
  segmentIndex: number;
  scrim: CanvasGradient | null;
  photoShadow: PhotoShadow | null;
  intro: IntroLayout | null;
  caption: CaptionLayout | null;
  stats: StatsLayout | null;
  outro: OutroLayout | null;
  distanceQuantized: number;
  distanceText: string;
  counterReached: number;
  counterTotal: number;
  counterText: string;
}

const caches = new WeakMap<Context2D, OverlayCache>();

function cacheFor(ctx: Context2D, o: OverlayContext): OverlayCache {
  let cache = caches.get(ctx);
  if (!cache) {
    cache = {
      width: 0, height: 0, scale: 0, font: o.film.settings.font, fontEpoch: -1,
      timeline: null, segmentIndex: 0,
      scrim: null, photoShadow: null, intro: null, caption: null, stats: null, outro: null,
      distanceQuantized: -1, distanceText: '', counterReached: -1, counterTotal: -1, counterText: '',
    };
    caches.set(ctx, cache);
  }
  const font = o.film.settings.font;
  const fontEpoch = currentFontEpoch();
  if (cache.width !== o.width || cache.height !== o.height || cache.scale !== o.scale || cache.font !== font || cache.fontEpoch !== fontEpoch) {
    cache.width = o.width;
    cache.height = o.height;
    cache.scale = o.scale;
    cache.font = font;
    cache.fontEpoch = fontEpoch;
    cache.scrim = null;
    cache.photoShadow = null;
    cache.intro = null;
    cache.caption = null;
    cache.stats = null;
    cache.outro = null;
  }
  return cache;
}

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function easeOutCubic(progress: number): number {
  const remaining = 1 - progress;
  return 1 - remaining * remaining * remaining;
}

/** Playback visits segments in order, so the search resumes from the previous frame's segment. */
function locateSegment(cache: OverlayCache, timeline: Timeline, time: number): number {
  const segments = timeline.segments;
  if (segments.length === 0) return -1;
  let index = cache.timeline === timeline ? Math.min(cache.segmentIndex, segments.length - 1) : 0;
  while (index > 0 && time < segments[index].start) index--;
  while (index < segments.length - 1 && time >= segments[index].end) index++;
  cache.timeline = timeline;
  cache.segmentIndex = index;
  return index;
}

function ellipsize(ctx: Context2D, text: string, maxWidth: number): string {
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

function wrapText(ctx: Context2D, text: string, maxWidth: number): { lines: string[]; brokeWord: boolean } {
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

function measureTabular(ctx: Context2D, font: string): TabularFont {
  ctx.font = font;
  const advances = new Float32Array(128);
  for (let code = 32; code < 127; code++) advances[code] = ctx.measureText(String.fromCharCode(code)).width;
  let digitWidth = 0;
  for (let code = 48; code <= 57; code++) digitWidth = Math.max(digitWidth, advances[code]);
  advances.fill(digitWidth, 48, 58);
  return { font, advances };
}

function tabularWidth(text: string, tabular: TabularFont): number {
  let width = 0;
  for (let index = 0; index < text.length; index++) width += tabular.advances[text.charCodeAt(index)];
  return width;
}

/** Draws ASCII text ending at `right`, one glyph per cell. Expects ctx.font set and textAlign 'center'. */
function drawTabular(ctx: Context2D, text: string, tabular: TabularFont, right: number, baseline: number): void {
  let x = right;
  for (let index = text.length - 1; index >= 0; index--) {
    const advance = tabular.advances[text.charCodeAt(index)];
    x -= advance;
    ctx.fillText(text[index], x + advance / 2, baseline);
  }
}

let flagEmojiSupported: boolean | null = null;

/** Windows ships no flag glyphs and draws the two letters instead; real flags are the only coloured result. */
function supportsFlagEmoji(): boolean {
  if (flagEmojiSupported !== null) return flagEmojiSupported;
  flagEmojiSupported = false;
  const size = 24;
  const { context } = createBuffer(size, size);
  context.font = `16px ${FLAG_FONT_FAMILY}`;
  context.textBaseline = 'top';
  context.fillStyle = '#000000';
  context.fillText('\u{1F1F0}\u{1F1F7}', 0, 2);
  const pixels = context.getImageData(0, 0, size, size).data;
  for (let offset = 0; offset < pixels.length; offset += 4) {
    if (pixels[offset + 3] > 0 && (pixels[offset] > 40 || pixels[offset + 1] > 40 || pixels[offset + 2] > 40)) {
      flagEmojiSupported = true;
      break;
    }
  }
  return flagEmojiSupported;
}

function flagEmoji(countryCode: string): string {
  if (countryCode.length !== 2) return '';
  const upper = countryCode.toUpperCase();
  const first = upper.charCodeAt(0) - 65;
  const second = upper.charCodeAt(1) - 65;
  if (first < 0 || first > 25 || second < 0 || second > 25 || !supportsFlagEmoji()) return '';
  return String.fromCodePoint(0x1f1e6 + first, 0x1f1e6 + second);
}

function countCountries(stops: Stop[]): number {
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

/** Dark wash behind the title and recap cards, densest at the centre where the text sits. */
function scrimGradient(ctx: Context2D, cache: OverlayCache): CanvasGradient {
  if (cache.scrim) return cache.scrim;
  const { width, height } = cache;
  const gradient = ctx.createRadialGradient(width / 2, height / 2, 0, width / 2, height / 2, Math.hypot(width, height) / 2);
  gradient.addColorStop(0, 'rgba(8, 10, 16, 0.66)');
  gradient.addColorStop(0.6, 'rgba(8, 10, 16, 0.44)');
  gradient.addColorStop(1, 'rgba(8, 10, 16, 0.34)');
  cache.scrim = gradient;
  return gradient;
}

function introLayout(ctx: Context2D, cache: OverlayCache, o: OverlayContext): IntroLayout {
  const settings = o.film.settings;
  const title = settings.title || o.film.name;
  const subtitle = settings.subtitle;
  const cached = cache.intro;
  if (cached && cached.title === title && cached.subtitle === subtitle) return cached;

  const { scale } = o;
  const maxWidth = o.width - CARD_MARGIN * 2 * scale;
  let titleFont = '';
  let titleSize = 0;
  let titleLetterSpacing = '0px';
  let titleLines: string[] = [];
  for (let attempt = 0; attempt < TITLE_SIZES.length && title; attempt++) {
    titleSize = TITLE_SIZES[attempt] * scale;
    titleFont = overlayFont(settings.font, 700, titleSize);
    titleLetterSpacing = `${(-0.015 * titleSize).toFixed(2)}px`;
    ctx.font = titleFont;
    ctx.letterSpacing = titleLetterSpacing;
    const wrapped = wrapText(ctx, title, maxWidth);
    titleLines = wrapped.lines;
    if (titleLines.length <= MAX_TITLE_LINES && !wrapped.brokeWord) break;
  }
  if (titleLines.length > MAX_TITLE_LINES) {
    titleLines.length = MAX_TITLE_LINES;
    titleLines[MAX_TITLE_LINES - 1] = ellipsize(ctx, `${titleLines[MAX_TITLE_LINES - 1]}…`, maxWidth);
  }
  ctx.letterSpacing = '0px';

  const subtitleFont = overlayFont(settings.font, 500, SUBTITLE_SIZE * scale);
  ctx.font = subtitleFont;
  const subtitleText = subtitle ? ellipsize(ctx, subtitle, maxWidth) : '';
  const blockHeight = titleLines.length * titleSize * 1.14
    + (subtitleText ? (18 + RULE_HEIGHT + 16 + SUBTITLE_SIZE) * scale : 0);

  cache.intro = { title, subtitle, titleFont, titleSize, titleLetterSpacing, titleLines, subtitleFont, subtitleText, blockHeight };
  return cache.intro;
}

function drawIntro(ctx: Context2D, cache: OverlayCache, o: OverlayContext): void {
  const layout = introLayout(ctx, cache, o);
  const { scale, width } = o;
  const opacity = o.frame.intro;
  ctx.globalAlpha = opacity;
  ctx.fillStyle = scrimGradient(ctx, cache);
  ctx.fillRect(0, 0, width, o.height);

  const centerX = width / 2;
  let y = (o.height - layout.blockHeight) / 2 + (1 - opacity) * 10 * scale;
  ctx.textAlign = 'center';
  ctx.fillStyle = INK;
  ctx.font = layout.titleFont;
  ctx.letterSpacing = layout.titleLetterSpacing;
  for (let line = 0; line < layout.titleLines.length; line++) {
    ctx.fillText(layout.titleLines[line], centerX, y + layout.titleSize * 0.9);
    y += layout.titleSize * 1.14;
  }
  ctx.letterSpacing = '0px';
  if (!layout.subtitleText) return;

  y += 18 * scale;
  ctx.fillStyle = o.film.settings.lineColor;
  ctx.fillRect(centerX - (RULE_WIDTH * scale) / 2, y, RULE_WIDTH * scale, RULE_HEIGHT * scale);
  y += (RULE_HEIGHT + 16) * scale;
  ctx.fillStyle = INK_SOFT;
  ctx.font = layout.subtitleFont;
  ctx.fillText(layout.subtitleText, centerX, y + SUBTITLE_SIZE * 0.82 * scale);
}

function statsLayout(ctx: Context2D, cache: OverlayCache, o: OverlayContext): StatsLayout {
  const { units, font } = o.film.settings;
  const totalDistance = o.timeline.totalDistance;
  const stopCount = o.film.stops.length;
  const cached = cache.stats;
  if (cached && cached.totalDistance === totalDistance && cached.units === units && cached.stopCount === stopCount) return cached;

  const { scale } = o;
  const totalInUnits = metersToUnits(totalDistance, units);
  const decimals = distanceDecimals(totalInUnits);
  const value = measureTabular(ctx, overlayFont(font, 700, STATS_VALUE_SIZE * scale));
  const counter = measureTabular(ctx, overlayFont(font, 600, STATS_SMALL_SIZE * scale));
  const smallFont = counter.font;
  ctx.font = smallFont;
  const unitWidth = ctx.measureText(units).width;
  const labelWidth = ctx.measureText(OVERLAY_LABELS.stops).width;
  const counterWidth = tabularWidth(`${stopCount}/${stopCount}`, counter);
  const valueWidth = tabularWidth(formatDistance(totalInUnits, decimals), value);

  const valueRowWidth = valueWidth + 5 * scale + unitWidth;
  const counterRowWidth = labelWidth + 6 * scale + counterWidth;
  const panelWidth = Math.ceil(Math.max(valueRowWidth, counterRowWidth) + STATS_PADDING_X * 2 * scale);
  const panelHeight = Math.round(62 * scale);
  const left = o.width - EDGE_MARGIN * scale - panelWidth;
  const top = o.height - EDGE_MARGIN * scale - panelHeight;
  const panel = new Path2D();
  panel.roundRect(left, top, panelWidth, panelHeight, 16 * scale);
  const textRight = left + panelWidth - STATS_PADDING_X * scale;

  cache.stats = {
    totalDistance, units, stopCount, decimals, value, counter, smallFont, panel, panelWidth, textRight,
    valueRight: textRight - unitWidth - 5 * scale,
    labelRight: textRight - counterWidth - 6 * scale,
    counterBaseline: top + 22 * scale,
    valueBaseline: top + 49 * scale,
  };
  return cache.stats;
}

function drawStats(ctx: Context2D, cache: OverlayCache, o: OverlayContext, layout: StatsLayout, opacity: number): void {
  const { frame } = o;
  const quantized = quantizeDistance(metersToUnits(frame.distanceSoFar, layout.units), layout.decimals);
  if (quantized !== cache.distanceQuantized) {
    cache.distanceQuantized = quantized;
    cache.distanceText = formatQuantizedDistance(quantized, layout.decimals);
  }
  const reached = Math.min(frame.reachedStops, layout.stopCount);
  if (reached !== cache.counterReached || layout.stopCount !== cache.counterTotal) {
    cache.counterReached = reached;
    cache.counterTotal = layout.stopCount;
    cache.counterText = `${reached}/${layout.stopCount}`;
  }

  ctx.globalAlpha = opacity;
  ctx.fillStyle = PANEL;
  ctx.fill(layout.panel);

  ctx.font = layout.smallFont;
  ctx.fillStyle = INK_MUTED;
  ctx.textAlign = 'right';
  ctx.fillText(OVERLAY_LABELS.stops, layout.labelRight, layout.counterBaseline);
  ctx.fillText(layout.units, layout.textRight, layout.valueBaseline);
  ctx.textAlign = 'center';
  ctx.fillStyle = INK_SOFT;
  drawTabular(ctx, cache.counterText, layout.counter, layout.textRight, layout.counterBaseline);
  ctx.fillStyle = INK;
  ctx.font = layout.value.font;
  drawTabular(ctx, cache.distanceText, layout.value, layout.valueRight, layout.valueBaseline);
}

function captionLayout(ctx: Context2D, cache: OverlayCache, o: OverlayContext, stop: Stop, maxWidth: number): CaptionLayout {
  const name = stop.name;
  const note = stop.caption ?? '';
  const countryCode = stop.countryCode ?? '';
  const cached = cache.caption;
  if (cached && cached.name === name && cached.note === note && cached.countryCode === countryCode && cached.maxWidth === maxWidth) return cached;

  const { scale } = o;
  const font = o.film.settings.font;
  const flag = flagEmoji(countryCode);
  const flagFont = `${(CAPTION_FLAG_SIZE * scale).toFixed(2)}px ${FLAG_FONT_FAMILY}`;
  ctx.font = flagFont;
  const flagSpace = flag ? ctx.measureText(flag).width + CAPTION_GAP * scale : 0;
  const maxTextWidth = maxWidth - CAPTION_PADDING_X * 2 * scale - flagSpace;

  const nameFont = overlayFont(font, 600, CAPTION_NAME_SIZE * scale);
  ctx.font = nameFont;
  const nameText = ellipsize(ctx, name, maxTextWidth);
  let textWidth = ctx.measureText(nameText).width;
  const noteFont = overlayFont(font, 400, CAPTION_NOTE_SIZE * scale);
  ctx.font = noteFont;
  const noteText = note ? ellipsize(ctx, note, maxTextWidth) : '';
  if (noteText) textWidth = Math.max(textWidth, ctx.measureText(noteText).width);

  const height = Math.round((noteText ? 64 : 46) * scale);
  const panel = new Path2D();
  panel.roundRect(0, 0, Math.ceil(CAPTION_PADDING_X * 2 * scale + flagSpace + textWidth), height, Math.min(height / 2, 22 * scale));

  cache.caption = {
    name, note, countryCode, maxWidth, flag, flagFont, nameFont, nameText, noteFont, noteText, height, panel,
    textX: CAPTION_PADDING_X * scale + flagSpace,
  };
  return cache.caption;
}

function drawCaption(ctx: Context2D, cache: OverlayCache, o: OverlayContext, segmentIndex: number, maxWidth: number, visibility: number): void {
  const { frame, scale } = o;
  const segments = o.timeline.segments;
  const segment: Segment | undefined = segments[segmentIndex];
  let stopIndex = -1;
  let entered = 1;
  let remaining = 1;
  if (frame.activeStop !== null) {
    stopIndex = frame.activeStop;
    if (segment && segment.kind === 'hold' && segment.stopIndex === stopIndex) entered = clamp01((frame.t - segment.start) / CAPTION_ENTER_SECONDS);
  } else if (segment && segment.kind !== 'hold') {
    // The caption of the stop just left lingers into the move (or the outro), fading out.
    const previous: Segment | undefined = segments[segmentIndex - 1];
    if (!previous || previous.kind !== 'hold' || previous.stopIndex === undefined) return;
    stopIndex = previous.stopIndex;
    entered = clamp01((frame.t - previous.start) / CAPTION_ENTER_SECONDS);
    remaining = 1 - clamp01((frame.t - segment.start) / CAPTION_EXIT_SECONDS);
  }
  const stop: Stop | undefined = o.film.stops[stopIndex];
  if (!stop || !stop.name) return;
  const eased = easeOutCubic(entered);
  const opacity = eased * remaining * visibility;
  if (opacity < INVISIBLE) return;

  const layout = captionLayout(ctx, cache, o, stop, maxWidth);
  const x = EDGE_MARGIN * scale - (1 - eased) * CAPTION_SLIDE * scale;
  const y = o.height - EDGE_MARGIN * scale - layout.height;
  ctx.globalAlpha = opacity;
  ctx.translate(x, y);
  ctx.fillStyle = PANEL;
  ctx.fill(layout.panel);
  ctx.textAlign = 'left';
  if (layout.flag) {
    ctx.font = layout.flagFont;
    ctx.fillStyle = INK;
    ctx.textBaseline = 'middle';
    ctx.fillText(layout.flag, CAPTION_PADDING_X * scale, layout.height / 2 + scale);
    ctx.textBaseline = 'alphabetic';
  }
  ctx.font = layout.nameFont;
  ctx.fillStyle = INK;
  ctx.fillText(layout.nameText, layout.textX, (layout.noteText ? 28 : 30) * scale);
  if (layout.noteText) {
    ctx.font = layout.noteFont;
    ctx.fillStyle = INK_SOFT;
    ctx.fillText(layout.noteText, layout.textX, 48 * scale);
  }
  ctx.translate(-x, -y);
}

function photoBox(width: number, height: number): typeof PHOTO_BOX_LANDSCAPE {
  return width > height * 1.2 ? PHOTO_BOX_LANDSCAPE : PHOTO_BOX_STACKED;
}

/** Largest device-pixel size a photo is drawn at, so callers can decode photos at exactly the needed resolution. */
export function photoCardImageSize(width: number, height: number, scale: number): { width: number; height: number } {
  const box = photoBox(width, height);
  return {
    width: Math.ceil(width * box.width - PHOTO_BORDER * 2 * scale),
    height: Math.ceil(height * box.height - PHOTO_BORDER * 2 * scale),
  };
}

/** A canvas shadow is a full blur on every frame; the card's shadow is blurred once per card size and reused as a sprite. */
function photoShadow(cache: OverlayCache, cardWidth: number, cardHeight: number, scale: number): PhotoShadow {
  const cached = cache.photoShadow;
  if (cached && cached.cardWidth === cardWidth && cached.cardHeight === cardHeight) return cached;
  const blur = PHOTO_SHADOW_BLUR * scale;
  const spread = blur * 2;
  const { canvas, context } = createBuffer(
    Math.ceil((cardWidth + spread * 2) / PHOTO_SHADOW_DOWNSCALE),
    Math.ceil((cardHeight + spread * 2) / PHOTO_SHADOW_DOWNSCALE),
  );
  // The rectangle itself is drawn off-canvas; only its shadow, offset back by the canvas width, lands on the sprite.
  context.shadowColor = 'rgba(0, 0, 0, 0.4)';
  context.shadowBlur = blur / PHOTO_SHADOW_DOWNSCALE;
  context.shadowOffsetX = canvas.width;
  context.fillRect(spread / PHOTO_SHADOW_DOWNSCALE - canvas.width, spread / PHOTO_SHADOW_DOWNSCALE, cardWidth / PHOTO_SHADOW_DOWNSCALE, cardHeight / PHOTO_SHADOW_DOWNSCALE);
  cache.photoShadow = { cardWidth, cardHeight, canvas, spread };
  return cache.photoShadow;
}

function drawPhotoCard(ctx: Context2D, cache: OverlayCache, o: OverlayContext, segment: Segment | undefined, visibility: number): void {
  const { frame, photos, scale } = o;
  if (frame.activeStop === null || photos.size === 0) return;
  const stop: Stop | undefined = o.film.stops[frame.activeStop];
  if (!stop) return;
  const photoIds = stop.photoIds;
  let availableCount = 0;
  for (let index = 0; index < photoIds.length; index++) if (photos.has(photoIds[index])) availableCount++;
  if (availableCount === 0) return;

  // The hold is split into one equal slot per photo; each photo enters and leaves inside its own slot.
  let slot = 0;
  let entered = 1;
  let remaining = 1;
  if (segment && segment.kind === 'hold' && segment.stopIndex === frame.activeStop && segment.end > segment.start) {
    const slotSeconds = (segment.end - segment.start) / availableCount;
    const elapsed = frame.t - segment.start;
    slot = Math.min(availableCount - 1, Math.max(0, Math.floor(elapsed / slotSeconds)));
    const slotElapsed = elapsed - slot * slotSeconds;
    entered = clamp01(slotElapsed / Math.min(PHOTO_ENTER_SECONDS, slotSeconds * 0.35));
    remaining = clamp01((slotSeconds - slotElapsed) / Math.min(PHOTO_EXIT_SECONDS, slotSeconds * 0.25));
  }
  let bitmap: ImageBitmap | undefined;
  for (let index = 0, seen = 0; index < photoIds.length; index++) {
    const candidate = photos.get(photoIds[index]);
    if (!candidate) continue;
    if (seen === slot) {
      bitmap = candidate;
      break;
    }
    seen++;
  }
  const eased = easeOutCubic(entered);
  const opacity = eased * remaining * visibility;
  if (!bitmap || opacity < INVISIBLE) return;

  const box = photoBox(o.width, o.height);
  const border = PHOTO_BORDER * scale;
  const fit = Math.min((o.width * box.width - border * 2) / bitmap.width, (o.height * box.height - border * 2) / bitmap.height);
  const imageWidth = bitmap.width * fit;
  const imageHeight = bitmap.height * fit;
  const cardWidth = imageWidth + border * 2;
  const cardHeight = imageHeight + border * 2;
  const shadow = photoShadow(cache, cardWidth, cardHeight, scale);
  const tiltDegrees = (slot % 2 === 0 ? -1 : 1) * (2 + (slot % 3) * 0.6);
  const zoom = 0.9 + 0.1 * eased - 0.03 * (1 - remaining);

  ctx.save();
  ctx.globalAlpha = opacity;
  ctx.translate(o.width * box.centerX, o.height * box.centerY);
  ctx.rotate(((tiltDegrees - (1 - eased) * 3) * Math.PI) / 180);
  ctx.scale(zoom, zoom);
  ctx.drawImage(
    shadow.canvas,
    -cardWidth / 2 - shadow.spread,
    -cardHeight / 2 - shadow.spread + PHOTO_SHADOW_OFFSET * scale,
    shadow.canvas.width * PHOTO_SHADOW_DOWNSCALE,
    shadow.canvas.height * PHOTO_SHADOW_DOWNSCALE,
  );
  ctx.fillStyle = INK;
  ctx.fillRect(-cardWidth / 2, -cardHeight / 2, cardWidth, cardHeight);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, -imageWidth / 2, -imageHeight / 2, imageWidth, imageHeight);
  ctx.restore();
}

function outroLayout(ctx: Context2D, cache: OverlayCache, o: OverlayContext): OutroLayout {
  const settings = o.film.settings;
  const { units, font } = settings;
  const title = settings.title || o.film.name;
  const totalDistance = o.timeline.totalDistance;
  const stopCount = o.film.stops.length;
  const countryCount = countCountries(o.film.stops);
  const cached = cache.outro;
  if (cached && cached.title === title && cached.totalDistance === totalDistance && cached.units === units
    && cached.stopCount === stopCount && cached.countryCount === countryCount) return cached;

  const { scale } = o;
  const totalInUnits = metersToUnits(totalDistance, units);
  const distanceText = formatDistance(totalInUnits, distanceDecimals(totalInUnits));
  const maxWidth = o.width - CARD_MARGIN * 2 * scale;
  const columns: OutroColumn[] = [
    { value: distanceText, suffix: units, label: OVERLAY_LABELS.distance, valueX: 0, suffixX: 0, dividerX: 0, centerX: 0 },
    { value: String(stopCount), suffix: '', label: OVERLAY_LABELS.stops, valueX: 0, suffixX: 0, dividerX: 0, centerX: 0 },
  ];
  if (countryCount > 0) columns.push({ value: String(countryCount), suffix: '', label: OVERLAY_LABELS.countries, valueX: 0, suffixX: 0, dividerX: 0, centerX: 0 });

  const labelFont = overlayFont(font, 500, OUTRO_LABEL_SIZE * scale);
  const gap = OUTRO_COLUMN_GAP * scale;
  let valueSize = OUTRO_VALUE_SIZE * scale;
  let valueFont = '';
  let suffixFont = '';
  let rowWidth = 0;
  // A second pass shrinks the figures when three columns do not fit (narrow 9:16 frames).
  for (let pass = 0; pass < 2; pass++) {
    valueFont = overlayFont(font, 700, valueSize);
    suffixFont = overlayFont(font, 600, valueSize * 0.45);
    let cursor = 0;
    for (const column of columns) {
      ctx.font = valueFont;
      const valueWidth = ctx.measureText(column.value).width;
      ctx.font = suffixFont;
      const suffixWidth = column.suffix ? ctx.measureText(column.suffix).width + valueSize * 0.14 : 0;
      ctx.font = labelFont;
      const columnWidth = Math.max(valueWidth + suffixWidth, ctx.measureText(column.label).width, OUTRO_MIN_COLUMN_WIDTH * scale);
      column.dividerX = cursor - gap / 2;
      column.centerX = cursor + columnWidth / 2;
      column.valueX = column.centerX - (valueWidth + suffixWidth) / 2;
      column.suffixX = column.valueX + valueWidth + valueSize * 0.14;
      cursor += columnWidth + gap;
    }
    rowWidth = cursor - gap;
    if (rowWidth <= maxWidth) break;
    valueSize = Math.max(OUTRO_MIN_VALUE_SIZE * scale, valueSize * (maxWidth / rowWidth) * 0.96);
  }

  const titleFont = overlayFont(font, 600, OUTRO_TITLE_SIZE * scale);
  ctx.font = titleFont;
  const titleText = title ? ellipsize(ctx, title, maxWidth) : '';
  const rowHeight = valueSize + (12 + OUTRO_LABEL_SIZE) * scale;
  const blockHeight = (titleText ? (OUTRO_TITLE_SIZE + 16 + RULE_HEIGHT + 26) * scale : 0) + rowHeight;

  cache.outro = {
    title, totalDistance, units, stopCount, countryCount,
    titleFont, titleText, valueFont, valueSize, suffixFont, labelFont, columns, rowWidth, rowHeight, blockHeight,
  };
  return cache.outro;
}

function drawOutro(ctx: Context2D, cache: OverlayCache, o: OverlayContext): void {
  const layout = outroLayout(ctx, cache, o);
  const { scale, width } = o;
  const opacity = o.frame.outro;
  ctx.globalAlpha = opacity;
  ctx.fillStyle = scrimGradient(ctx, cache);
  ctx.fillRect(0, 0, width, o.height);

  const centerX = width / 2;
  let y = (o.height - layout.blockHeight) / 2 + (1 - opacity) * 10 * scale;
  if (layout.titleText) {
    ctx.textAlign = 'center';
    ctx.font = layout.titleFont;
    ctx.fillStyle = INK_SOFT;
    ctx.fillText(layout.titleText, centerX, y + OUTRO_TITLE_SIZE * 0.82 * scale);
    y += (OUTRO_TITLE_SIZE + 16) * scale;
    ctx.fillStyle = o.film.settings.lineColor;
    ctx.fillRect(centerX - (RULE_WIDTH * scale) / 2, y, RULE_WIDTH * scale, RULE_HEIGHT * scale);
    y += (RULE_HEIGHT + 26) * scale;
  }

  const valueBaseline = y + layout.valueSize * 0.8;
  const labelBaseline = y + layout.valueSize + (12 + OUTRO_LABEL_SIZE * 0.82) * scale;
  const rowLeft = centerX - layout.rowWidth / 2;
  const columns = layout.columns;
  for (let index = 0; index < columns.length; index++) {
    const column = columns[index];
    if (index > 0) {
      ctx.fillStyle = DIVIDER;
      ctx.fillRect(rowLeft + column.dividerX, y + layout.rowHeight * 0.1, Math.max(1, scale), layout.rowHeight * 0.8);
    }
    ctx.textAlign = 'left';
    ctx.fillStyle = INK;
    ctx.font = layout.valueFont;
    ctx.fillText(column.value, rowLeft + column.valueX, valueBaseline);
    if (column.suffix) {
      ctx.fillStyle = INK_SOFT;
      ctx.font = layout.suffixFont;
      ctx.fillText(column.suffix, rowLeft + column.suffixX, valueBaseline);
    }
    ctx.textAlign = 'center';
    ctx.fillStyle = INK_MUTED;
    ctx.font = layout.labelFont;
    ctx.fillText(column.label, rowLeft + column.centerX, labelBaseline);
  }
}

/** Draws title card, stop caption + flag, stats (distance), photo card, outro recap. */
export function drawOverlay(ctx: Context2D, o: OverlayContext): void {
  const { frame, scale } = o;
  const cache = cacheFor(ctx, o);
  const segmentIndex = locateSegment(cache, o.timeline, frame.t);
  // Stop-level elements step aside while a full-frame card is up.
  const visibility = (1 - frame.intro) * (1 - frame.outro);

  ctx.save();
  ctx.textBaseline = 'alphabetic';
  if (visibility >= INVISIBLE) {
    drawPhotoCard(ctx, cache, o, o.timeline.segments[segmentIndex], visibility);
    let captionMaxWidth = o.width - EDGE_MARGIN * 2 * scale;
    if (o.film.settings.showStats && o.film.stops.length > 0) {
      const stats = statsLayout(ctx, cache, o);
      drawStats(ctx, cache, o, stats, visibility);
      captionMaxWidth -= stats.panelWidth + 12 * scale;
    }
    drawCaption(ctx, cache, o, segmentIndex, Math.min(captionMaxWidth, o.width * 0.62), visibility);
  }
  if (frame.intro >= INVISIBLE) drawIntro(ctx, cache, o);
  if (frame.outro >= INVISIBLE) drawOutro(ctx, cache, o);
  ctx.restore();
}
