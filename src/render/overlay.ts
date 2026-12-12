// OWNER: render agent. Canvas-2D overlay drawn on top of the map, identical in preview and export.
import type { Corner, Film, FilmSettings, FontId, Stop } from '../core/types';
import { getLanguage, messagesFor, type Language } from '../i18n';
import type { FrameState, Segment, Timeline } from '../core/timeline';
import { attributionFor } from '../map/attribution';
import { createBuffer, type BufferCanvas, type Context2D } from './canvasBuffer';
import { createBoldCache, drawBoldIntro, drawBoldOutro, resetBoldCache, type BoldCache } from './cardBold';
import { drawPostcard, type CardKind, type PostcardCache } from './cardPostcard';
import { cornerAcross, cornerPlan, isLeftCorner, isTopCorner } from './corners';
import type { DateRange } from './dateRange';
import { FLAG_FONT_FAMILY, currentFontEpoch, overlayFont } from './fonts';
import { distanceDecimals, formatDistance, formatQuantizedDistance, metersToUnits, quantizeDistance } from './format';
import { OVERLAY_MESSAGES } from './messages';
import {
  CARD_MARGIN, DIVIDER, EDGE_MARGIN, INK, INK_MUTED, INK_SOFT, INVISIBLE, PANEL,
  clamp01, dodgeLogo, easeOutCubic, ellipsize, fitText, isLandscape, recapFigures, recapSource, sameRecap, widestLine,
  type LogoZone, type RecapFigure, type RecapSource,
} from './overlayKit';
import { photoSlotAt, photoSlotCount } from './photoSlots';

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
  /** Decoded photo thumbnails by id (already loaded; drawing must not await). The logo is looked up here under `settings.logoId`. */
  photos: Map<string, ImageBitmap>;
  /** First and last capture time of the film's photos; the postcard card prints the range when given. */
  dateRange?: DateRange | null;
  /** Draws the intro/outro card alone, without stats, caption, photos, logo or map credit (design thumbnails). */
  cardsOnly?: boolean;
}

// All lengths below are CSS pixels of the canonical viewport (short side 540); multiply by `scale` to draw.
const TITLE_SIZES = [56, 48, 40, 34, 28];
const MAX_TITLE_LINES = 3;
const SUBTITLE_SIZE = 19;
const RULE_WIDTH = 40;
const RULE_HEIGHT = 3;

/** Space kept between two elements sharing an edge or a corner. */
const CORNER_GAP = 12;

const CAPTION_ENTER_SECONDS = 0.5;
const CAPTION_EXIT_SECONDS = 0.6;
const CAPTION_SLIDE = 18;
const CAPTION_NAME_SIZE = 20;
const CAPTION_NOTE_SIZE = 13.5;
const CAPTION_FLAG_SIZE = 22;
const CAPTION_PADDING_X = 16;
const CAPTION_GAP = 10;
const CAPTION_HEIGHT = 46;
const CAPTION_HEIGHT_WITH_NOTE = 64;

const STATS_VALUE_SIZE = 24;
const STATS_SMALL_SIZE = 12;
const STATS_PADDING_X = 14;
const STATS_PANEL_HEIGHT = 62;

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

const LOGO_SHADOW_BLUR = 6;
const LOGO_SHADOW_OFFSET = 2;
const LOGO_MIN_SIZE = 0.03;
const LOGO_MAX_SIZE = 0.5;

const ATTRIBUTION_SIZE = 9.5;
/** Baseline distance from the frame edge: the credit sits in the margin band outside the corner panels. */
const ATTRIBUTION_EDGE = 8.5;
const ATTRIBUTION_HALO = 2.2;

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
  /** Extent of the centred block, for keeping it clear of the logo. */
  blockWidth: number;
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
  width: number;
  height: number;
  textX: number;
  /** Rounded panel with its top-left corner at the origin. */
  panel: Path2D;
}

interface StatsLayout {
  totalDistance: number;
  units: Film['settings']['units'];
  stopCount: number;
  corner: Corner;
  language: Language;
  stopsLabel: string;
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

interface OutroColumn extends RecapFigure {
  /** Left edge of the value, of its suffix and of the divider before the column, and the column centre; relative to the row's left edge. */
  valueX: number;
  suffixX: number;
  dividerX: number;
  centerX: number;
}

interface OutroLayout {
  source: RecapSource;
  titleFont: string;
  titleText: string;
  valueFont: string;
  valueSize: number;
  suffixFont: string;
  labelFont: string;
  columns: OutroColumn[];
  rowWidth: number;
  rowHeight: number;
  blockWidth: number;
  blockHeight: number;
}

interface PhotoShadow {
  cardWidth: number;
  cardHeight: number;
  canvas: BufferCanvas;
  /** Device pixels the sprite extends past every card edge. */
  spread: number;
}

/** The logo scaled to its drawn size with its shadow, so each frame is one blit instead of a blur. */
interface LogoSprite {
  bitmap: ImageBitmap;
  size: number;
  canvas: BufferCanvas;
  /** Device pixels of the drawn logo, and of shadow room around it. */
  width: number;
  height: number;
  spread: number;
}

interface AttributionSprite {
  text: string;
  canvas: BufferCanvas;
  textWidth: number;
  /** Device pixels from the sprite's left edge to the text, and from its top to the baseline. */
  pad: number;
  baseline: number;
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
  bold: BoldCache;
  postcard: PostcardCache;
  logo: LogoSprite | null;
  /** Rewritten every frame a card is drawn; kept here so that costs no allocation. */
  logoZone: LogoZone;
  attribution: AttributionSprite | null;
  attributionSettings: FilmSettings | null;
  attributionLegs: Film['legs'] | null;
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
      bold: createBoldCache(), postcard: { sprite: null },
      logoZone: { active: false, left: false, top: false, width: 0, height: 0 },
      logo: null, attribution: null, attributionSettings: null, attributionLegs: null,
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
    resetBoldCache(cache.bold);
    cache.postcard.sprite = null;
    cache.logo = null;
    cache.attribution = null;
    cache.attributionSettings = null;
    cache.attributionLegs = null;
  }
  return cache;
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
  const fitted = fitText(ctx, title, maxWidth, MAX_TITLE_LINES, TITLE_SIZES, scale, -0.015, (size) => overlayFont(settings.font, 700, size));
  ctx.font = fitted.font;
  ctx.letterSpacing = fitted.letterSpacing;
  let blockWidth = widestLine(ctx, fitted.lines);
  ctx.letterSpacing = '0px';

  const subtitleFont = overlayFont(settings.font, 500, SUBTITLE_SIZE * scale);
  ctx.font = subtitleFont;
  const subtitleText = subtitle ? ellipsize(ctx, subtitle, maxWidth) : '';
  if (subtitleText) blockWidth = Math.max(blockWidth, ctx.measureText(subtitleText).width);
  const blockHeight = fitted.lines.length * fitted.size * 1.14
    + (subtitleText ? (18 + RULE_HEIGHT + 16 + SUBTITLE_SIZE) * scale : 0);

  cache.intro = {
    title, subtitle, titleFont: fitted.font, titleSize: fitted.size, titleLetterSpacing: fitted.letterSpacing, titleLines: fitted.lines,
    subtitleFont, subtitleText, blockWidth, blockHeight,
  };
  return cache.intro;
}

function drawIntro(ctx: Context2D, cache: OverlayCache, o: OverlayContext, logoZone: LogoZone): void {
  const layout = introLayout(ctx, cache, o);
  const { scale, width } = o;
  const opacity = o.frame.intro;
  ctx.globalAlpha = opacity;
  ctx.fillStyle = scrimGradient(ctx, cache);
  ctx.fillRect(0, 0, width, o.height);

  const centerX = width / 2;
  const top = (o.height - layout.blockHeight) / 2;
  let y = top + dodgeLogo(o, logoZone, centerX - layout.blockWidth / 2, centerX + layout.blockWidth / 2, top, top + layout.blockHeight)
    + (1 - opacity) * 10 * scale;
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

function statsLayout(ctx: Context2D, cache: OverlayCache, o: OverlayContext, corner: Corner): StatsLayout {
  const { units, font } = o.film.settings;
  const totalDistance = o.timeline.totalDistance;
  const stopCount = o.film.stops.length;
  const language = getLanguage();
  const cached = cache.stats;
  if (cached && cached.totalDistance === totalDistance && cached.units === units && cached.stopCount === stopCount && cached.corner === corner && cached.language === language) return cached;

  const { scale } = o;
  const totalInUnits = metersToUnits(totalDistance, units);
  const decimals = distanceDecimals(totalInUnits);
  const value = measureTabular(ctx, overlayFont(font, 700, STATS_VALUE_SIZE * scale));
  const counter = measureTabular(ctx, overlayFont(font, 600, STATS_SMALL_SIZE * scale));
  const smallFont = counter.font;
  ctx.font = smallFont;
  const unitWidth = ctx.measureText(units).width;
  const stopsLabel = messagesFor(OVERLAY_MESSAGES, language).stops;
  const labelWidth = ctx.measureText(stopsLabel).width;
  const counterWidth = tabularWidth(`${stopCount}/${stopCount}`, counter);
  const valueWidth = tabularWidth(formatDistance(totalInUnits, decimals), value);

  const valueRowWidth = valueWidth + 5 * scale + unitWidth;
  const counterRowWidth = labelWidth + 6 * scale + counterWidth;
  const panelWidth = Math.ceil(Math.max(valueRowWidth, counterRowWidth) + STATS_PADDING_X * 2 * scale);
  const panelHeight = Math.round(STATS_PANEL_HEIGHT * scale);
  const left = isLeftCorner(corner) ? EDGE_MARGIN * scale : o.width - EDGE_MARGIN * scale - panelWidth;
  const top = isTopCorner(corner) ? EDGE_MARGIN * scale : o.height - EDGE_MARGIN * scale - panelHeight;
  const panel = new Path2D();
  panel.roundRect(left, top, panelWidth, panelHeight, 16 * scale);
  const textRight = left + panelWidth - STATS_PADDING_X * scale;

  cache.stats = {
    totalDistance, units, stopCount, corner, language, stopsLabel, decimals, value, counter, smallFont, panel, panelWidth, textRight,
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
  ctx.fillText(layout.stopsLabel, layout.labelRight, layout.counterBaseline);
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

  const width = Math.ceil(CAPTION_PADDING_X * 2 * scale + flagSpace + textWidth);
  const height = Math.round((noteText ? CAPTION_HEIGHT_WITH_NOTE : CAPTION_HEIGHT) * scale);
  const panel = new Path2D();
  panel.roundRect(0, 0, width, height, Math.min(height / 2, 22 * scale));

  cache.caption = {
    name, note, countryCode, maxWidth, flag, flagFont, nameFont, nameText, noteFont, noteText, width, height, panel,
    textX: CAPTION_PADDING_X * scale + flagSpace,
  };
  return cache.caption;
}

function drawCaption(ctx: Context2D, cache: OverlayCache, o: OverlayContext, segmentIndex: number, maxWidth: number, visibility: number, corner: Corner): void {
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
  // The panel slides in from the frame edge of its own corner.
  const slide = (1 - eased) * CAPTION_SLIDE * scale;
  const x = isLeftCorner(corner) ? EDGE_MARGIN * scale - slide : o.width - EDGE_MARGIN * scale - layout.width + slide;
  const y = isTopCorner(corner) ? EDGE_MARGIN * scale : o.height - EDGE_MARGIN * scale - layout.height;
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
  return isLandscape(width, height) ? PHOTO_BOX_LANDSCAPE : PHOTO_BOX_STACKED;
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

/** `clearTop` and `clearBottom` are device pixels at each edge the card must stay out of (corner elements live there). */
function drawPhotoCard(ctx: Context2D, cache: OverlayCache, o: OverlayContext, segment: Segment | undefined, visibility: number, clearTop: number, clearBottom: number): void {
  const { frame, photos, scale } = o;
  if (frame.activeStop === null || photos.size === 0) return;
  const stop: Stop | undefined = o.film.stops[frame.activeStop];
  if (!stop) return;
  const photoIds = stop.photoIds;
  let availableCount = 0;
  for (let index = 0; index < photoIds.length; index++) if (photos.has(photoIds[index])) availableCount++;
  if (availableCount === 0) return;

  // The hold is split into equal turns, one per photo that fits; each photo enters and leaves inside its own turn.
  let slot = 0;
  let entered = 1;
  let remaining = 1;
  if (segment && segment.kind === 'hold' && segment.stopIndex === frame.activeStop && segment.end > segment.start) {
    const holdSeconds = segment.end - segment.start;
    const slotCount = photoSlotCount(holdSeconds, availableCount);
    const slotSeconds = holdSeconds / slotCount;
    const elapsed = frame.t - segment.start;
    slot = photoSlotAt(elapsed, holdSeconds, slotCount);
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
  const boxTop = Math.max(o.height * (box.centerY - box.height / 2), clearTop);
  const boxBottom = Math.min(o.height * (box.centerY + box.height / 2), o.height - clearBottom);
  if (boxBottom - boxTop <= border * 4) return;
  const fit = Math.min((o.width * box.width - border * 2) / bitmap.width, (boxBottom - boxTop - border * 2) / bitmap.height);
  const imageWidth = bitmap.width * fit;
  const imageHeight = bitmap.height * fit;
  const cardWidth = imageWidth + border * 2;
  const cardHeight = imageHeight + border * 2;
  const shadow = photoShadow(cache, cardWidth, cardHeight, scale);
  const tiltDegrees = (slot % 2 === 0 ? -1 : 1) * (2 + (slot % 3) * 0.6);
  const zoom = 0.9 + 0.1 * eased - 0.03 * (1 - remaining);

  ctx.save();
  ctx.globalAlpha = opacity;
  ctx.translate(o.width * box.centerX, (boxTop + boxBottom) / 2);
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
  const cached = cache.outro;
  if (cached && sameRecap(cached.source, o)) return cached;

  const { scale } = o;
  const font = o.film.settings.font;
  const source = recapSource(o);
  const maxWidth = o.width - CARD_MARGIN * 2 * scale;
  const columns: OutroColumn[] = recapFigures(o).map((figure) => ({ ...figure, valueX: 0, suffixX: 0, dividerX: 0, centerX: 0 }));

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
  const titleText = source.title ? ellipsize(ctx, source.title, maxWidth) : '';
  const blockWidth = Math.max(rowWidth, titleText ? ctx.measureText(titleText).width : 0);
  const rowHeight = valueSize + (12 + OUTRO_LABEL_SIZE) * scale;
  const blockHeight = (titleText ? (OUTRO_TITLE_SIZE + 16 + RULE_HEIGHT + 26) * scale : 0) + rowHeight;

  cache.outro = { source, titleFont, titleText, valueFont, valueSize, suffixFont, labelFont, columns, rowWidth, rowHeight, blockWidth, blockHeight };
  return cache.outro;
}

function drawOutro(ctx: Context2D, cache: OverlayCache, o: OverlayContext, logoZone: LogoZone): void {
  const layout = outroLayout(ctx, cache, o);
  const { scale, width } = o;
  const opacity = o.frame.outro;
  ctx.globalAlpha = opacity;
  ctx.fillStyle = scrimGradient(ctx, cache);
  ctx.fillRect(0, 0, width, o.height);

  const centerX = width / 2;
  const top = (o.height - layout.blockHeight) / 2;
  let y = top + dodgeLogo(o, logoZone, centerX - layout.blockWidth / 2, centerX + layout.blockWidth / 2, top, top + layout.blockHeight)
    + (1 - opacity) * 10 * scale;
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

function drawCard(ctx: Context2D, cache: OverlayCache, o: OverlayContext, kind: CardKind, logoZone: LogoZone): void {
  switch (o.film.settings.cardDesign) {
    case 'bold':
      if (kind === 'intro') drawBoldIntro(ctx, cache.bold, o, logoZone);
      else drawBoldOutro(ctx, cache.bold, o, logoZone);
      break;
    case 'postcard':
      drawPostcard(ctx, cache.postcard, o, kind, logoZone);
      break;
    default:
      if (kind === 'intro') drawIntro(ctx, cache, o, logoZone);
      else drawOutro(ctx, cache, o, logoZone);
  }
}

function logoSprite(cache: OverlayCache, o: OverlayContext, bitmap: ImageBitmap): LogoSprite {
  const size = o.film.settings.logoSize;
  const cached = cache.logo;
  if (cached && cached.bitmap === bitmap && cached.size === size) return cached;

  // `logoSize` is the width of a landscape logo; a tall one is fitted into the same square instead of towering.
  const box = Math.min(LOGO_MAX_SIZE, Math.max(LOGO_MIN_SIZE, size)) * Math.min(o.width, o.height);
  const fit = box / Math.max(bitmap.width, bitmap.height);
  const width = Math.max(1, Math.round(bitmap.width * fit));
  const height = Math.max(1, Math.round(bitmap.height * fit));
  const spread = Math.ceil((LOGO_SHADOW_BLUR * 2 + LOGO_SHADOW_OFFSET) * o.scale);
  const { canvas, context } = createBuffer(width + spread * 2, height + spread * 2);
  context.imageSmoothingQuality = 'high';
  context.shadowColor = 'rgba(0, 0, 0, 0.3)';
  context.shadowBlur = LOGO_SHADOW_BLUR * o.scale;
  context.shadowOffsetY = LOGO_SHADOW_OFFSET * o.scale;
  context.drawImage(bitmap, spread, spread, width, height);
  cache.logo = { bitmap, size, canvas, width, height, spread };
  return cache.logo;
}

/** `stackOffset` moves the logo along its edge past the stats panel when both were asked into one corner. */
function drawLogo(ctx: Context2D, o: OverlayContext, sprite: LogoSprite, corner: Corner, stackOffset: number): void {
  const margin = EDGE_MARGIN * o.scale;
  const x = isLeftCorner(corner) ? margin : o.width - margin - sprite.width;
  const y = isTopCorner(corner) ? margin + stackOffset : o.height - margin - stackOffset - sprite.height;
  ctx.globalAlpha = 1;
  ctx.drawImage(sprite.canvas, Math.round(x) - sprite.spread, Math.round(y) - sprite.spread);
}

/** The map credit as a sprite: its dark halo keeps it readable on any basemap without restroking text each frame. */
function attributionSprite(ctx: Context2D, cache: OverlayCache, o: OverlayContext): AttributionSprite {
  const settings = o.film.settings;
  const cached = cache.attribution;
  if (cached && cache.attributionSettings === settings && cache.attributionLegs === o.film.legs) return cached;
  cache.attributionSettings = settings;
  cache.attributionLegs = o.film.legs;
  const text = attributionFor(o.film);
  if (cached && cached.text === text) return cached;

  const { scale } = o;
  const fontSize = ATTRIBUTION_SIZE * scale;
  const font = overlayFont(settings.font, 500, fontSize);
  ctx.font = font;
  const shown = ellipsize(ctx, text, o.width - EDGE_MARGIN * 2 * scale);
  const textWidth = Math.ceil(ctx.measureText(shown).width);
  const pad = Math.ceil(ATTRIBUTION_HALO * scale) + 1;
  const baseline = pad + Math.ceil(fontSize);
  const { canvas, context } = createBuffer(textWidth + pad * 2, baseline + Math.ceil(fontSize * 0.4) + pad);
  context.font = font;
  context.textBaseline = 'alphabetic';
  context.lineJoin = 'round';
  context.lineWidth = ATTRIBUTION_HALO * scale;
  context.strokeStyle = 'rgba(8, 10, 16, 0.5)';
  context.strokeText(shown, pad, baseline);
  context.fillStyle = 'rgba(255, 255, 255, 0.84)';
  context.fillText(shown, pad, baseline);
  cache.attribution = { text, canvas, textWidth, pad, baseline };
  return cache.attribution;
}

function drawAttribution(ctx: Context2D, cache: OverlayCache, o: OverlayContext, corner: Corner): void {
  const sprite = attributionSprite(ctx, cache, o);
  const { scale } = o;
  const x = isLeftCorner(corner) ? EDGE_MARGIN * scale : o.width - EDGE_MARGIN * scale - sprite.textWidth;
  const baseline = isTopCorner(corner) ? (ATTRIBUTION_EDGE + ATTRIBUTION_SIZE * 0.72) * scale : o.height - ATTRIBUTION_EDGE * scale;
  ctx.globalAlpha = 1;
  ctx.drawImage(sprite.canvas, Math.round(x) - sprite.pad, Math.round(baseline) - sprite.baseline);
}

/**
 * Device pixels the corner elements take at the top (or bottom) edge above the columns the photo card stands in,
 * including the gap to keep; 0 when that edge is free there.
 */
function occupiedEdge(o: OverlayContext, top: boolean, statsCorner: Corner | null, logoCorner: Corner | null, logoExtent: number, captionCorner: Corner): number {
  const { scale } = o;
  // In a wide frame the card stands on the right; otherwise it is centred under both corners.
  const everyColumn = !isLandscape(o.width, o.height);
  let occupied = 0;
  if (statsCorner !== null && isTopCorner(statsCorner) === top && (everyColumn || !isLeftCorner(statsCorner))) occupied = STATS_PANEL_HEIGHT * scale;
  if (logoCorner !== null && isTopCorner(logoCorner) === top && (everyColumn || !isLeftCorner(logoCorner))) occupied = Math.max(occupied, logoExtent);
  if (isTopCorner(captionCorner) === top && (everyColumn || !isLeftCorner(captionCorner))) occupied = Math.max(occupied, CAPTION_HEIGHT_WITH_NOTE * scale);
  return occupied > 0 ? occupied + (EDGE_MARGIN + CORNER_GAP) * scale : 0;
}

/** Draws title card, stop caption + flag, stats (distance), photo card, outro recap, logo watermark and map credit. */
export function drawOverlay(ctx: Context2D, o: OverlayContext): void {
  const { frame, scale } = o;
  const settings = o.film.settings;
  const cache = cacheFor(ctx, o);
  const segmentIndex = locateSegment(cache, o.timeline, frame.t);
  // Stop-level elements step aside while a full-frame card is up.
  const visibility = (1 - frame.intro) * (1 - frame.outro);
  const chrome = !o.cardsOnly;

  const statsCorner = chrome && settings.showStats && o.film.stops.length > 0 ? settings.statsCorner : null;
  const logoBitmap = chrome && settings.logoId !== null ? o.photos.get(settings.logoId) : undefined;
  const logo = logoBitmap ? logoSprite(cache, o, logoBitmap) : null;
  const logoCorner = logo ? settings.logoCorner : null;
  const plan = cornerPlan(statsCorner, logoCorner);
  const logoStackOffset = plan.logoStacked ? (STATS_PANEL_HEIGHT + CORNER_GAP) * scale : 0;

  ctx.save();
  ctx.textBaseline = 'alphabetic';
  if (chrome && visibility >= INVISIBLE) {
    const logoExtent = logo ? logoStackOffset + logo.height : 0;
    drawPhotoCard(
      ctx, cache, o, o.timeline.segments[segmentIndex], visibility,
      occupiedEdge(o, true, statsCorner, logoCorner, logoExtent, plan.caption),
      occupiedEdge(o, false, statsCorner, logoCorner, logoExtent, plan.caption),
    );
    // The caption gives way to whatever sits across from it on the same edge.
    let captionMaxWidth = o.width - EDGE_MARGIN * 2 * scale;
    const acrossCaption = cornerAcross(plan.caption);
    if (statsCorner !== null) {
      const stats = statsLayout(ctx, cache, o, statsCorner);
      drawStats(ctx, cache, o, stats, visibility);
      if (statsCorner === acrossCaption) captionMaxWidth -= stats.panelWidth + CORNER_GAP * scale;
    }
    if (logo && logoCorner === acrossCaption && statsCorner !== acrossCaption) captionMaxWidth -= logo.width + CORNER_GAP * scale;
    drawCaption(ctx, cache, o, segmentIndex, Math.min(captionMaxWidth, o.width * 0.62), visibility, plan.caption);
  }
  if (frame.intro >= INVISIBLE || frame.outro >= INVISIBLE) {
    const zone = cache.logoZone;
    zone.active = logo !== null && logoCorner !== null;
    if (logo && logoCorner !== null) {
      zone.left = isLeftCorner(logoCorner);
      zone.top = isTopCorner(logoCorner);
      zone.width = EDGE_MARGIN * scale + logo.width;
      zone.height = EDGE_MARGIN * scale + logoStackOffset + logo.height;
    }
    if (frame.intro >= INVISIBLE) drawCard(ctx, cache, o, 'intro', zone);
    if (frame.outro >= INVISIBLE) drawCard(ctx, cache, o, 'outro', zone);
  }
  if (chrome) {
    if (logo && logoCorner !== null) drawLogo(ctx, o, logo, logoCorner, logoStackOffset);
    drawAttribution(ctx, cache, o, plan.attribution);
  }
  ctx.restore();
}
