// 'postcard' card design: a perforated stamp-like paper card holding a sketch of the whole route beside the text.
// The card never changes while it is on screen, so it is painted once into a sprite and only composited per frame.
import type { FilmSettings, Stop } from '../core/types';
import { getLanguage, type Language } from '../i18n';
import { createBuffer, type BufferCanvas, type Context2D } from './canvasBuffer';
import { formatDateRange } from './dateRange';
import { overlayFont } from './fonts';
import type { OverlayContext } from './overlay';
import { LOGO_CLEARANCE, dodgeLogo, easeOutCubic, ellipsize, fitText, isLandscape, recapFigures, recapTitle, wrapClamped, type LogoZone } from './overlayKit';
import { sketchPoints } from './routeSketch';

export type CardKind = 'intro' | 'outro';

const SCRIM = 'rgba(8, 10, 16, 0.46)';
const PAPER = '#f7f2e8';
const PAPER_SHADE = '#e9e2d3';
const PAPER_INK = '#27221d';
const PAPER_INK_SOFT = 'rgba(39, 34, 29, 0.76)';
const PAPER_INK_MUTED = 'rgba(39, 34, 29, 0.56)';
const PAPER_RULE = 'rgba(39, 34, 29, 0.16)';
const PAPER_GRID = 'rgba(39, 34, 29, 0.07)';
/** Route colours lighter than this vanish on the paper and are swapped for ink. */
const MAX_ACCENT_LUMINANCE = 0.7;

/** The resting tilt is baked into the sprite so the settled card is drawn 1:1 and its text stays crisp. */
const TILT = (-2 * Math.PI) / 180;
const ENTER_TWIST = (3 * Math.PI) / 180;
const ENTER_DROP = 16;
const SHADOW_SPREAD = 44;
const PERFORATION_RADIUS = 4.5;
const PERFORATION_PITCH = 15;
const FRAME_INSET = 14;
const CONTENT_INSET = 28;
const SKETCH_GAP = 24;
const CARD_ASPECT_LANDSCAPE = 0.58;
const MIN_CARD_WIDTH_LANDSCAPE = 440;
const MIN_CARD_HEIGHT_STACKED = 320;

const INTRO_TITLE_SIZES = [34, 30, 27, 24, 21, 18];
const TITLE_LINE_HEIGHT = 1.2;
const OUTRO_TITLE_SIZES = [19, 17, 15];
const DATE_SIZE = 11.5;
const DATE_BLOCK = 24;
const SUBTITLE_SIZE = 14;
const SUBTITLE_ADVANCE = 20;
const ROUTE_LINE_BLOCK = 38;

interface PostcardSprite {
  kind: CardKind;
  title: string;
  subtitle: string;
  stops: readonly Stop[];
  lineColor: string;
  lineStyle: FilmSettings['lineStyle'];
  units: FilmSettings['units'];
  totalDistance: number;
  dateFrom: number;
  dateTo: number;
  cardWidth: number;
  cardHeight: number;
  language: Language;
  canvas: BufferCanvas;
}

export interface PostcardCache {
  sprite: PostcardSprite | null;
}

function accentOnPaper(color: string): string {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color);
  if (!match) return color;
  const luminance = (0.2126 * parseInt(match[1], 16) + 0.7152 * parseInt(match[2], 16) + 0.0722 * parseInt(match[3], 16)) / 255;
  return luminance > MAX_ACCENT_LUMINANCE ? PAPER_INK : color;
}

/** Paper with stamp perforations bitten out of every edge. */
function drawPaper(context: Context2D, width: number, height: number): void {
  context.fillStyle = PAPER;
  context.fillRect(0, 0, width, height);
  context.globalCompositeOperation = 'destination-out';
  context.beginPath();
  const columns = Math.max(1, Math.round(width / PERFORATION_PITCH));
  const rows = Math.max(1, Math.round(height / PERFORATION_PITCH));
  for (let column = 0; column < columns; column++) {
    const x = ((column + 0.5) * width) / columns;
    for (const y of [0, height]) {
      context.moveTo(x + PERFORATION_RADIUS, y);
      context.arc(x, y, PERFORATION_RADIUS, 0, Math.PI * 2);
    }
  }
  for (let row = 0; row < rows; row++) {
    const y = ((row + 0.5) * height) / rows;
    for (const x of [0, width]) {
      context.moveTo(x + PERFORATION_RADIUS, y);
      context.arc(x, y, PERFORATION_RADIUS, 0, Math.PI * 2);
    }
  }
  context.fill();
  context.globalCompositeOperation = 'source-over';
}

/** The whole route from stop coordinates alone: legs as gentle arcs, the first stop filled. */
function drawSketch(context: Context2D, o: OverlayContext, left: number, top: number, width: number, height: number, accent: string): void {
  context.fillStyle = PAPER_SHADE;
  context.beginPath();
  context.roundRect(left, top, width, height, 5);
  context.fill();

  context.strokeStyle = PAPER_GRID;
  context.lineWidth = 1;
  context.beginPath();
  const gridStep = Math.max(22, Math.min(width, height) / 4);
  for (let x = left + gridStep; x < left + width - 1; x += gridStep) {
    context.moveTo(x, top);
    context.lineTo(x, top + height);
  }
  for (let y = top + gridStep; y < top + height - 1; y += gridStep) {
    context.moveTo(left, y);
    context.lineTo(left + width, y);
  }
  context.stroke();

  const stops = o.film.stops;
  if (stops.length === 0) return;
  const points = sketchPoints(stops.map((stop) => stop.lngLat), width, height, Math.min(width, height) * 0.14);
  context.translate(left, top);
  if (stops.length > 1) {
    context.strokeStyle = accent;
    context.lineWidth = 2.5;
    context.lineJoin = 'round';
    context.lineCap = 'round';
    if (o.film.settings.lineStyle === 'dashed') context.setLineDash([6, 6]);
    context.beginPath();
    context.moveTo(points[0], points[1]);
    for (let index = 1; index < stops.length; index++) {
      const fromX = points[index * 2 - 2];
      const fromY = points[index * 2 - 1];
      const toX = points[index * 2];
      const toY = points[index * 2 + 1];
      // Each leg bows towards the top of the card, like a flight path.
      const side = toX >= fromX ? 1 : -1;
      const bow = 0.16 * side;
      context.quadraticCurveTo((fromX + toX) / 2 + (toY - fromY) * bow, (fromY + toY) / 2 - (toX - fromX) * bow, toX, toY);
    }
    context.stroke();
    context.setLineDash([]);
  }
  for (let index = 0; index < stops.length; index++) {
    const endpoint = index === 0 || index === stops.length - 1;
    context.beginPath();
    context.arc(points[index * 2], points[index * 2 + 1], endpoint ? 4.5 : 3.2, 0, Math.PI * 2);
    context.fillStyle = index === 0 ? accent : PAPER;
    context.fill();
    context.strokeStyle = accent;
    context.lineWidth = 2;
    context.stroke();
  }
  context.translate(-left, -top);
}

/** Date line (when the photos carry dates), title and accent rule; returns the y below them. */
function drawHeading(
  context: Context2D, o: OverlayContext, left: number, top: number, accent: string,
  title: { font: string; size: number; letterSpacing: string; lines: string[] }, titleAdvance: number, ruleBelow: boolean,
): number {
  const font = o.film.settings.font;
  let y = top;
  context.textAlign = 'left';
  if (o.dateRange) {
    context.font = overlayFont(font, 600, DATE_SIZE);
    context.letterSpacing = '0.9px';
    context.fillStyle = PAPER_INK_MUTED;
    context.fillText(formatDateRange(o.dateRange), left, y + DATE_SIZE * 0.86);
    context.letterSpacing = '0px';
    y += DATE_BLOCK;
  }
  context.font = title.font;
  context.letterSpacing = title.letterSpacing;
  context.fillStyle = PAPER_INK;
  for (const line of title.lines) {
    context.fillText(line, left, y + title.size * 0.9);
    y += titleAdvance;
  }
  context.letterSpacing = '0px';
  if (ruleBelow) {
    y += 10;
    context.fillStyle = accent;
    context.fillRect(left, y, 28, 3);
    y += 3;
  }
  return y;
}

function drawIntroText(context: Context2D, o: OverlayContext, left: number, top: number, width: number, height: number, accent: string): void {
  const settings = o.film.settings;
  const stops = o.film.stops;
  let bodyHeight = height;
  const firstName = stops.length > 1 ? stops[0].name : '';
  const lastName = stops.length > 1 ? stops[stops.length - 1].name : '';
  if (firstName && lastName) {
    // Where the trip starts and ends, set like the address line of a postcard.
    bodyHeight -= ROUTE_LINE_BLOCK;
    context.fillStyle = PAPER_RULE;
    context.fillRect(left, top + bodyHeight + 10, width, 1);
    context.font = overlayFont(settings.font, 500, 12);
    context.fillStyle = PAPER_INK_MUTED;
    context.textAlign = 'left';
    context.fillText(ellipsize(context, `${firstName} → ${lastName}`, width), left, top + height - 6);
  }

  const subtitleFont = overlayFont(settings.font, 500, SUBTITLE_SIZE);
  context.font = subtitleFont;
  let subtitleLines = settings.subtitle ? wrapClamped(context, settings.subtitle, width, 2) : [];
  const fitTitle = (firstSize: number) =>
    fitText(context, recapTitle(o), width, 3, INTRO_TITLE_SIZES.slice(firstSize), 1, -0.012, (size) => overlayFont(settings.font, 700, size));
  let title = fitTitle(0);
  const blockHeight = () => (o.dateRange ? DATE_BLOCK : 0) + title.lines.length * title.size * TITLE_LINE_HEIGHT
    + (subtitleLines.length > 0 ? 13 + 12 + subtitleLines.length * SUBTITLE_ADVANCE : 0);
  // A short card (square frames) cannot hold three title lines and two subtitle lines:
  // the subtitle gives up a line first, then the title steps down in size.
  for (let firstSize = 0; blockHeight() > bodyHeight; ) {
    if (subtitleLines.length > 1) {
      context.font = subtitleFont;
      subtitleLines = wrapClamped(context, settings.subtitle, width, 1);
    } else if (++firstSize < INTRO_TITLE_SIZES.length) {
      title = fitTitle(firstSize);
    } else {
      break;
    }
  }
  const titleAdvance = title.size * TITLE_LINE_HEIGHT;
  const totalHeight = blockHeight();

  let y = drawHeading(context, o, left, top + Math.max(0, (bodyHeight - totalHeight) / 2), accent, title, titleAdvance, subtitleLines.length > 0);
  if (subtitleLines.length === 0) return;
  y += 12;
  context.font = subtitleFont;
  context.fillStyle = PAPER_INK_SOFT;
  for (const line of subtitleLines) {
    context.fillText(line, left, y + SUBTITLE_SIZE);
    y += SUBTITLE_ADVANCE;
  }
}

/** The recap as ruled rows, label on the left and figure on the right. */
function drawOutroText(context: Context2D, o: OverlayContext, left: number, top: number, width: number, height: number, accent: string): void {
  const font = o.film.settings.font;
  const figures = recapFigures(o);
  const title = fitText(context, recapTitle(o), width, 2, OUTRO_TITLE_SIZES, 1, -0.01, (size) => overlayFont(font, 700, size));
  const titleAdvance = title.size * 1.22;
  const headingHeight = (o.dateRange ? DATE_BLOCK : 0) + title.lines.length * titleAdvance + 13 + 6;
  const rowHeight = Math.max(26, Math.min(40, (height - headingHeight) / figures.length));
  const totalHeight = headingHeight + rowHeight * figures.length;

  let y = drawHeading(context, o, left, top + Math.max(0, (height - totalHeight) / 2), accent, title, titleAdvance, true) + 6;
  const valueSize = Math.min(25, rowHeight * 0.66);
  const valueFont = overlayFont(font, 700, valueSize);
  const suffixFont = overlayFont(font, 600, 12);
  const labelFont = overlayFont(font, 500, 12.5);
  for (let index = 0; index < figures.length; index++) {
    const figure = figures[index];
    const baseline = y + rowHeight / 2 + valueSize * 0.36;
    context.textAlign = 'left';
    context.font = labelFont;
    context.fillStyle = PAPER_INK_MUTED;
    context.fillText(figure.label, left, baseline);
    context.textAlign = 'right';
    let right = left + width;
    if (figure.suffix) {
      context.font = suffixFont;
      context.fillStyle = PAPER_INK_SOFT;
      context.fillText(figure.suffix, right, baseline);
      right -= context.measureText(figure.suffix).width + 4;
    }
    context.font = valueFont;
    context.fillStyle = PAPER_INK;
    context.fillText(figure.value, right, baseline);
    y += rowHeight;
    if (index < figures.length - 1) {
      context.fillStyle = PAPER_RULE;
      context.fillRect(left, y, width, 1);
    }
  }
  context.textAlign = 'left';
}

/** Result of `measureCard`, reused so sizing the card each frame allocates nothing. */
const cardSize = { width: 0, height: 0 };

/** Card size in CSS pixels. A card that would reach into the logo's corner gives way, down to a size that still reads. */
function measureCard(o: OverlayContext, logoZone: LogoZone): void {
  const { scale } = o;
  const landscape = isLandscape(o.width, o.height);
  const frameWidth = o.width / scale;
  const frameHeight = o.height / scale;
  let width = landscape ? Math.min(640, frameWidth - 128) : Math.min(440, frameWidth - 84);
  let height = landscape ? width * CARD_ASPECT_LANDSCAPE : Math.min(width * 1.28, frameHeight * 0.74);
  const sideRoom = logoZone.active ? (frameWidth - width) / 2 - logoZone.width / scale - LOGO_CLEARANCE : 0;
  const edgeRoom = logoZone.active ? (frameHeight - height) / 2 - logoZone.height / scale - LOGO_CLEARANCE : 0;
  if (sideRoom < 0 && edgeRoom < 0) {
    // A wide card gives way sideways and a stacked one vertically, down to a size that still reads.
    if (landscape) {
      width = Math.max(MIN_CARD_WIDTH_LANDSCAPE, width + sideRoom * 2);
      height = width * CARD_ASPECT_LANDSCAPE;
    } else {
      height = Math.max(MIN_CARD_HEIGHT_STACKED, height + edgeRoom * 2);
    }
  }
  cardSize.width = Math.round(width);
  cardSize.height = Math.round(height);
}

function paintSprite(o: OverlayContext, kind: CardKind, cardWidth: number, cardHeight: number): BufferCanvas {
  const { scale } = o;
  const landscape = isLandscape(o.width, o.height);

  const paper = createBuffer(Math.ceil(cardWidth * scale), Math.ceil(cardHeight * scale));
  paper.context.scale(scale, scale);
  drawPaper(paper.context, cardWidth, cardHeight);

  const spriteWidth = cardWidth * Math.cos(TILT) + cardHeight * Math.abs(Math.sin(TILT)) + SHADOW_SPREAD * 2;
  const spriteHeight = cardWidth * Math.abs(Math.sin(TILT)) + cardHeight * Math.cos(TILT) + SHADOW_SPREAD * 2;
  const { canvas, context } = createBuffer(Math.ceil(spriteWidth * scale), Math.ceil(spriteHeight * scale));
  // Everything below is drawn in CSS pixels of the card, with its top-left corner at the origin.
  context.scale(scale, scale);
  context.translate(spriteWidth / 2, spriteHeight / 2);
  context.rotate(TILT);
  context.translate(-cardWidth / 2, -cardHeight / 2);
  context.shadowColor = 'rgba(0, 0, 0, 0.42)';
  context.shadowBlur = 26 * scale;
  context.shadowOffsetY = 12 * scale;
  context.drawImage(paper.canvas, 0, 0, cardWidth, cardHeight);
  context.shadowColor = 'transparent';
  context.shadowBlur = 0;
  context.shadowOffsetY = 0;

  const accent = accentOnPaper(o.film.settings.lineColor);
  context.strokeStyle = accent;
  context.lineWidth = 1.25;
  context.strokeRect(FRAME_INSET, FRAME_INSET, cardWidth - FRAME_INSET * 2, cardHeight - FRAME_INSET * 2);

  const contentWidth = cardWidth - CONTENT_INSET * 2;
  const contentHeight = cardHeight - CONTENT_INSET * 2;
  const sketchWidth = landscape ? Math.round(contentWidth * 0.46) : contentWidth;
  const sketchHeight = landscape ? contentHeight : Math.round(contentHeight * 0.44);
  drawSketch(context, o, CONTENT_INSET, CONTENT_INSET, sketchWidth, sketchHeight, accent);

  const textLeft = landscape ? CONTENT_INSET + sketchWidth + SKETCH_GAP : CONTENT_INSET;
  const textTop = landscape ? CONTENT_INSET : CONTENT_INSET + sketchHeight + SKETCH_GAP * 0.75;
  const textWidth = cardWidth - CONTENT_INSET - textLeft;
  const textHeight = cardHeight - CONTENT_INSET - textTop;
  context.textBaseline = 'alphabetic';
  if (kind === 'intro') drawIntroText(context, o, textLeft, textTop, textWidth, textHeight, accent);
  else drawOutroText(context, o, textLeft, textTop, textWidth, textHeight, accent);
  return canvas;
}

function spriteFor(cache: PostcardCache, o: OverlayContext, kind: CardKind, logoZone: LogoZone): PostcardSprite {
  measureCard(o, logoZone);
  const cardWidth = cardSize.width;
  const cardHeight = cardSize.height;
  const settings = o.film.settings;
  const title = recapTitle(o);
  const dateFrom = o.dateRange ? o.dateRange.from : -1;
  const dateTo = o.dateRange ? o.dateRange.to : -1;
  const language = getLanguage();
  const cached = cache.sprite;
  if (cached && cached.kind === kind && cached.title === title && cached.subtitle === settings.subtitle && cached.stops === o.film.stops
    && cached.lineColor === settings.lineColor && cached.lineStyle === settings.lineStyle && cached.units === settings.units
    && cached.totalDistance === o.timeline.totalDistance && cached.dateFrom === dateFrom && cached.dateTo === dateTo
    && cached.cardWidth === cardWidth && cached.cardHeight === cardHeight && cached.language === language) return cached;
  // One slot for both cards: the intro and the outro are never on screen together.
  cache.sprite = {
    kind, title, subtitle: settings.subtitle, stops: o.film.stops, lineColor: settings.lineColor, lineStyle: settings.lineStyle,
    units: settings.units, totalDistance: o.timeline.totalDistance, dateFrom, dateTo, cardWidth, cardHeight, language,
    canvas: paintSprite(o, kind, cardWidth, cardHeight),
  };
  return cache.sprite;
}

export function drawPostcard(ctx: Context2D, cache: PostcardCache, o: OverlayContext, kind: CardKind, logoZone: LogoZone): void {
  const sprite = spriteFor(cache, o, kind, logoZone);
  const { canvas } = sprite;
  const opacity = kind === 'intro' ? o.frame.intro : o.frame.outro;
  const eased = easeOutCubic(opacity);
  ctx.globalAlpha = opacity;
  ctx.fillStyle = SCRIM;
  ctx.fillRect(0, 0, o.width, o.height);

  const centerX = o.width / 2;
  // A card already at its smallest moves off the logo instead.
  const halfWidth = (sprite.cardWidth * o.scale) / 2;
  const halfHeight = (sprite.cardHeight * o.scale) / 2;
  const restingY = o.height / 2 + dodgeLogo(o, logoZone, centerX - halfWidth, centerX + halfWidth, o.height / 2 - halfHeight, o.height / 2 + halfHeight);
  const centerY = restingY + (1 - eased) * ENTER_DROP * o.scale;
  if (eased > 0.999) {
    ctx.drawImage(canvas, Math.round(centerX - canvas.width / 2), Math.round(centerY - canvas.height / 2));
    return;
  }
  const zoom = 0.94 + 0.06 * eased;
  ctx.save();
  ctx.translate(centerX, centerY);
  ctx.rotate(-(1 - eased) * ENTER_TWIST);
  ctx.scale(zoom, zoom);
  ctx.drawImage(canvas, -canvas.width / 2, -canvas.height / 2);
  ctx.restore();
}
