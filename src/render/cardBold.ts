// 'bold' card design: a heavy, tightly set, left-aligned block beside an accent bar; the subtitle reads as a kicker above.
import type { Context2D } from './canvasBuffer';
import { overlayFont } from './fonts';
import type { OverlayContext } from './overlay';
import {
  INK, INK_MUTED, INK_SOFT,
  dodgeLogo, easeOutCubic, ellipsize, fitText, isLandscape, recapFigures, recapSource, sameRecap, widestLine,
  type LogoZone, type RecapFigure, type RecapSource,
} from './overlayKit';

const SIDE_MARGIN_LANDSCAPE = 56;
const SIDE_MARGIN_STACKED = 36;
const BAR_WIDTH = 8;
const BAR_GAP = 22;
/** Widest the title block grows in a wide frame, so the map stays visible beside it. */
const MAX_BLOCK_SHARE = 0.74;
const ENTER_SLIDE = 28;

const HEAVY_WEIGHT = 800;
/** Horizontal scale of the heavy type: condensed without needing a condensed face for every font. */
const SQUEEZE = 0.9;
const HEAVY_TRACKING = -0.02;
const TITLE_SIZES = [88, 76, 66, 56, 48, 40, 34, 28];
const TITLE_LINE_HEIGHT = 1.08;
const MAX_TITLE_LINES = 3;

const KICKER_SIZE = 15;
const KICKER_TRACKING = 0.16;
const KICKER_GAP = 16;

const ROW_VALUE_SIZE = 68;
const COLUMN_VALUE_SIZE = 78;
const MIN_VALUE_SIZE = 30;
const SUFFIX_RATIO = 0.34;
const LABEL_SIZE = 13;
const LABEL_TRACKING = 0.08;
const LABEL_GAP = 12;
const ROW_GAP = 44;
const COLUMN_GAP = 28;

interface BoldIntroLayout {
  title: string;
  subtitle: string;
  barLeft: number;
  textLeft: number;
  kickerFont: string;
  kickerLetterSpacing: string;
  kickerText: string;
  /** Baselines are measured from the top of the block. */
  kickerBaseline: number;
  titleFont: string;
  titleLetterSpacing: string;
  titleLines: string[];
  titleBaseline: number;
  lineAdvance: number;
  /** Right edge of the widest line, from the frame's left edge. */
  blockRight: number;
  blockHeight: number;
}

interface BoldFigure extends RecapFigure {
  /** Offsets from the top-left of the figures area. */
  left: number;
  top: number;
  suffixLeft: number;
}

interface BoldOutroLayout {
  source: RecapSource;
  barLeft: number;
  textLeft: number;
  kickerFont: string;
  kickerLetterSpacing: string;
  kickerText: string;
  kickerBaseline: number;
  figuresTop: number;
  valueFont: string;
  valueLetterSpacing: string;
  suffixFont: string;
  labelFont: string;
  labelLetterSpacing: string;
  figures: BoldFigure[];
  /** Baselines are measured from the top of each figure. */
  valueBaseline: number;
  labelBaseline: number;
  blockRight: number;
  blockHeight: number;
}

export interface BoldCache {
  scrim: CanvasGradient | null;
  intro: BoldIntroLayout | null;
  outro: BoldOutroLayout | null;
}

export function createBoldCache(): BoldCache {
  return { scrim: null, intro: null, outro: null };
}

export function resetBoldCache(cache: BoldCache): void {
  cache.scrim = null;
  cache.intro = null;
  cache.outro = null;
}

/** Dark wash densest on the left, where the block sits. */
function scrim(ctx: Context2D, cache: BoldCache, o: OverlayContext): CanvasGradient {
  if (cache.scrim) return cache.scrim;
  const gradient = ctx.createLinearGradient(0, 0, o.width, 0);
  gradient.addColorStop(0, 'rgba(8, 10, 16, 0.82)');
  gradient.addColorStop(0.55, 'rgba(8, 10, 16, 0.54)');
  gradient.addColorStop(1, 'rgba(8, 10, 16, 0.3)');
  cache.scrim = gradient;
  return gradient;
}

function barLeftOf(o: OverlayContext): number {
  return (isLandscape(o.width, o.height) ? SIDE_MARGIN_LANDSCAPE : SIDE_MARGIN_STACKED) * o.scale;
}

function tracking(em: number, sizeInPixels: number): string {
  return `${(em * sizeInPixels).toFixed(2)}px`;
}

function introLayout(ctx: Context2D, cache: BoldCache, o: OverlayContext): BoldIntroLayout {
  const settings = o.film.settings;
  const title = settings.title || o.film.name;
  const subtitle = settings.subtitle;
  const cached = cache.intro;
  if (cached && cached.title === title && cached.subtitle === subtitle) return cached;

  const { scale } = o;
  const barLeft = barLeftOf(o);
  const textLeft = barLeft + (BAR_WIDTH + BAR_GAP) * scale;
  const maxWidth = Math.min(o.width - textLeft - barLeft, isLandscape(o.width, o.height) ? o.width * MAX_BLOCK_SHARE : o.width);

  const kickerFont = overlayFont(settings.font, 600, KICKER_SIZE * scale);
  const kickerLetterSpacing = tracking(KICKER_TRACKING, KICKER_SIZE * scale);
  let kickerText = '';
  let kickerBaseline = 0;
  let blockWidth = 0;
  let cursor = 0;
  if (subtitle) {
    ctx.font = kickerFont;
    ctx.letterSpacing = kickerLetterSpacing;
    kickerText = ellipsize(ctx, subtitle.toUpperCase(), maxWidth);
    const kickerMetrics = ctx.measureText(kickerText);
    kickerBaseline = kickerMetrics.actualBoundingBoxAscent;
    blockWidth = kickerMetrics.width;
    ctx.letterSpacing = '0px';
    cursor = kickerBaseline + KICKER_GAP * scale;
  }

  const fitted = fitText(ctx, title.toUpperCase(), maxWidth / SQUEEZE, MAX_TITLE_LINES, TITLE_SIZES, scale, HEAVY_TRACKING, (size) => overlayFont(settings.font, HEAVY_WEIGHT, size));
  const lineAdvance = fitted.size * TITLE_LINE_HEIGHT;
  let titleBaseline = cursor;
  let blockHeight = cursor;
  if (fitted.lines.length > 0) {
    // The bar spans the ink exactly, so the block is measured rather than assumed from the font size.
    ctx.font = fitted.font;
    ctx.letterSpacing = fitted.letterSpacing;
    titleBaseline = cursor + ctx.measureText(fitted.lines[0]).actualBoundingBoxAscent;
    blockWidth = Math.max(blockWidth, widestLine(ctx, fitted.lines) * SQUEEZE);
    const lastDescent = Math.max(0, ctx.measureText(fitted.lines[fitted.lines.length - 1]).actualBoundingBoxDescent);
    ctx.letterSpacing = '0px';
    blockHeight = titleBaseline + (fitted.lines.length - 1) * lineAdvance + lastDescent;
  }

  cache.intro = {
    title, subtitle, barLeft, textLeft,
    kickerFont, kickerLetterSpacing, kickerText, kickerBaseline,
    titleFont: fitted.font, titleLetterSpacing: fitted.letterSpacing, titleLines: fitted.lines, titleBaseline, lineAdvance,
    blockRight: textLeft + blockWidth, blockHeight,
  };
  return cache.intro;
}

/** Scrim, growing accent bar and kicker; returns the text's left edge for this frame. */
function drawBlockFrame(
  ctx: Context2D, cache: BoldCache, o: OverlayContext, opacity: number, top: number, blockHeight: number,
  layout: { barLeft: number; textLeft: number; kickerFont: string; kickerLetterSpacing: string; kickerText: string; kickerBaseline: number },
): number {
  const { scale } = o;
  const eased = easeOutCubic(opacity);
  ctx.globalAlpha = opacity;
  ctx.fillStyle = scrim(ctx, cache, o);
  ctx.fillRect(0, 0, o.width, o.height);

  const barHeight = blockHeight * eased;
  ctx.fillStyle = o.film.settings.lineColor;
  ctx.fillRect(layout.barLeft, top + (blockHeight - barHeight) / 2, BAR_WIDTH * scale, barHeight);

  const textLeft = layout.textLeft - (1 - eased) * ENTER_SLIDE * scale;
  ctx.textAlign = 'left';
  if (layout.kickerText) {
    ctx.font = layout.kickerFont;
    ctx.letterSpacing = layout.kickerLetterSpacing;
    ctx.fillStyle = INK_SOFT;
    ctx.fillText(layout.kickerText, textLeft, top + layout.kickerBaseline);
    ctx.letterSpacing = '0px';
  }
  return textLeft;
}

/** Top of a vertically centred block, moved off the logo's corner when the two would meet. */
function blockTop(o: OverlayContext, logoZone: LogoZone, layout: { barLeft: number; blockRight: number; blockHeight: number }): number {
  const top = (o.height - layout.blockHeight) / 2;
  return top + dodgeLogo(o, logoZone, layout.barLeft, layout.blockRight, top, top + layout.blockHeight);
}

export function drawBoldIntro(ctx: Context2D, cache: BoldCache, o: OverlayContext, logoZone: LogoZone): void {
  const layout = introLayout(ctx, cache, o);
  const top = blockTop(o, logoZone, layout);
  const textLeft = drawBlockFrame(ctx, cache, o, o.frame.intro, top, layout.blockHeight, layout);

  ctx.font = layout.titleFont;
  ctx.letterSpacing = layout.titleLetterSpacing;
  ctx.fillStyle = INK;
  ctx.translate(textLeft, top);
  ctx.scale(SQUEEZE, 1);
  for (let line = 0; line < layout.titleLines.length; line++) {
    ctx.fillText(layout.titleLines[line], 0, layout.titleBaseline + line * layout.lineAdvance);
  }
  ctx.scale(1 / SQUEEZE, 1);
  ctx.translate(-textLeft, -top);
  ctx.letterSpacing = '0px';
}

function outroLayout(ctx: Context2D, cache: BoldCache, o: OverlayContext): BoldOutroLayout {
  const cached = cache.outro;
  if (cached && sameRecap(cached.source, o)) return cached;

  const { scale } = o;
  const font = o.film.settings.font;
  const landscape = isLandscape(o.width, o.height);
  const source = recapSource(o);
  const barLeft = barLeftOf(o);
  const textLeft = barLeft + (BAR_WIDTH + BAR_GAP) * scale;
  const maxWidth = o.width - textLeft - barLeft;

  const kickerFont = overlayFont(font, 600, KICKER_SIZE * scale);
  const kickerLetterSpacing = tracking(KICKER_TRACKING, KICKER_SIZE * scale);
  let kickerText = '';
  let kickerBaseline = 0;
  let blockWidth = 0;
  let figuresTop = 0;
  if (source.title) {
    ctx.font = kickerFont;
    ctx.letterSpacing = kickerLetterSpacing;
    kickerText = ellipsize(ctx, source.title.toUpperCase(), maxWidth);
    const kickerMetrics = ctx.measureText(kickerText);
    kickerBaseline = kickerMetrics.actualBoundingBoxAscent;
    blockWidth = kickerMetrics.width;
    ctx.letterSpacing = '0px';
    figuresTop = kickerBaseline + (KICKER_GAP + 6) * scale;
  }

  const labelFont = overlayFont(font, 600, LABEL_SIZE * scale);
  const labelLetterSpacing = tracking(LABEL_TRACKING, LABEL_SIZE * scale);
  const figures: BoldFigure[] = recapFigures(o).map((figure) => ({ ...figure, left: 0, top: 0, suffixLeft: 0 }));
  let valueSize = (landscape ? ROW_VALUE_SIZE : COLUMN_VALUE_SIZE) * scale;
  let valueFont = '';
  let valueLetterSpacing = '0px';
  let suffixFont = '';
  let valueBaseline = 0;
  let figuresHeight = 0;
  let figuresWidth = 0;
  // A second pass shrinks the figures when they do not fit the frame's width.
  for (let pass = 0; pass < 2; pass++) {
    valueFont = overlayFont(font, HEAVY_WEIGHT, valueSize);
    valueLetterSpacing = tracking(HEAVY_TRACKING, valueSize);
    suffixFont = overlayFont(font, 700, valueSize * SUFFIX_RATIO);
    ctx.font = valueFont;
    valueBaseline = ctx.measureText('0').actualBoundingBoxAscent;
    const figureHeight = valueBaseline + (LABEL_GAP + LABEL_SIZE) * scale;
    const suffixGap = valueSize * 0.1;
    let cursor = 0;
    let widest = 0;
    for (const figure of figures) {
      ctx.font = valueFont;
      ctx.letterSpacing = valueLetterSpacing;
      const valueWidth = ctx.measureText(figure.value).width * SQUEEZE;
      ctx.letterSpacing = '0px';
      ctx.font = suffixFont;
      const suffixWidth = figure.suffix ? suffixGap + ctx.measureText(figure.suffix).width : 0;
      ctx.font = labelFont;
      ctx.letterSpacing = labelLetterSpacing;
      const width = Math.max(valueWidth + suffixWidth, ctx.measureText(figure.label).width);
      ctx.letterSpacing = '0px';
      figure.suffixLeft = valueWidth + suffixGap;
      figure.left = landscape ? cursor : 0;
      figure.top = landscape ? 0 : cursor;
      cursor += landscape ? width + ROW_GAP * scale : figureHeight + COLUMN_GAP * scale;
      widest = Math.max(widest, width);
    }
    figuresWidth = landscape ? cursor - ROW_GAP * scale : widest;
    figuresHeight = landscape ? figureHeight : cursor - COLUMN_GAP * scale;
    if (figuresWidth <= maxWidth || valueSize <= MIN_VALUE_SIZE * scale) break;
    valueSize = Math.max(MIN_VALUE_SIZE * scale, valueSize * (maxWidth / figuresWidth) * 0.96);
  }

  cache.outro = {
    source, barLeft, textLeft, kickerFont, kickerLetterSpacing, kickerText, kickerBaseline, figuresTop,
    valueFont, valueLetterSpacing, suffixFont, labelFont, labelLetterSpacing, figures, valueBaseline,
    labelBaseline: valueBaseline + (LABEL_GAP + LABEL_SIZE * 0.8) * scale,
    blockRight: textLeft + Math.max(blockWidth, figuresWidth),
    blockHeight: figuresTop + figuresHeight,
  };
  return cache.outro;
}

export function drawBoldOutro(ctx: Context2D, cache: BoldCache, o: OverlayContext, logoZone: LogoZone): void {
  const layout = outroLayout(ctx, cache, o);
  const top = blockTop(o, logoZone, layout);
  const textLeft = drawBlockFrame(ctx, cache, o, o.frame.outro, top, layout.blockHeight, layout);

  const figures = layout.figures;
  for (let index = 0; index < figures.length; index++) {
    const figure = figures[index];
    const x = textLeft + figure.left;
    const valueBaseline = top + layout.figuresTop + figure.top + layout.valueBaseline;
    ctx.font = layout.valueFont;
    ctx.letterSpacing = layout.valueLetterSpacing;
    ctx.fillStyle = INK;
    ctx.translate(x, valueBaseline);
    ctx.scale(SQUEEZE, 1);
    ctx.fillText(figure.value, 0, 0);
    ctx.scale(1 / SQUEEZE, 1);
    ctx.translate(-x, -valueBaseline);
    ctx.letterSpacing = '0px';
    if (figure.suffix) {
      ctx.font = layout.suffixFont;
      ctx.fillStyle = INK_SOFT;
      ctx.fillText(figure.suffix, x + figure.suffixLeft, valueBaseline);
    }
    ctx.font = layout.labelFont;
    ctx.letterSpacing = layout.labelLetterSpacing;
    ctx.fillStyle = INK_MUTED;
    ctx.fillText(figure.label, x, top + layout.figuresTop + figure.top + layout.labelBaseline);
    ctx.letterSpacing = '0px';
  }
}
