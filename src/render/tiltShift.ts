import { createBuffer, supportsCanvasFilter, type Buffer2D, type BufferCanvas, type Context2D } from './canvasBuffer';

const COLOR_GRADE = 'saturate(1.3) contrast(1.05)';
/** Blurred bands carry no fine detail, so they are filtered at half resolution (a quarter of the pixels). */
const BUFFER_DOWNSCALE = 2;
const REFERENCE_SHORT_SIDE = 1080;

/** Two stacked blurs approximate a lens: a mild one reaching towards the centre, a strong one hugging the edges. */
const BANDS = [
  { blurAtReference: 3, opaqueUntil: 0.1, clearFrom: 0.4, fallbackDownscale: 4 },
  { blurAtReference: 9, opaqueUntil: 0, clearFrom: 0.26, fallbackDownscale: 8 },
] as const;

interface BlurBand {
  canvas: BufferCanvas;
  context: Context2D;
  mask: CanvasGradient;
  filter: string;
  /** Draws the source this far past every edge so the blur never samples transparency at the frame border. */
  overscan: number;
  /** Only when this band's own context has no `filter` (WebKit): a tiny canvas whose upscaling stands in for the blur. */
  softener: Buffer2D | null;
}

interface TiltShiftBuffers {
  width: number;
  height: number;
  bands: BlurBand[];
}

const buffersByTarget = new WeakMap<Context2D, TiltShiftBuffers>();

function smoothstep(value: number): number {
  return value * value * (3 - 2 * value);
}

/** Vertical alpha mask: opaque at the top and bottom edges, clear across the focused centre band. */
function createMask(context: Context2D, height: number, opaqueUntil: number, clearFrom: number): CanvasGradient {
  const gradient = context.createLinearGradient(0, 0, 0, height);
  const steps = 6;
  for (let step = 0; step <= steps; step++) {
    const progress = step / steps;
    const offset = opaqueUntil + (clearFrom - opaqueUntil) * progress;
    const color = `rgba(0, 0, 0, ${(1 - smoothstep(progress)).toFixed(4)})`;
    gradient.addColorStop(offset, color);
    gradient.addColorStop(1 - offset, color);
  }
  return gradient;
}

function createBuffers(width: number, height: number): TiltShiftBuffers {
  const bufferWidth = Math.max(1, Math.round(width / BUFFER_DOWNSCALE));
  const bufferHeight = Math.max(1, Math.round(height / BUFFER_DOWNSCALE));
  const blurScale = Math.min(width, height) / REFERENCE_SHORT_SIDE / BUFFER_DOWNSCALE;
  const bands = BANDS.map((band): BlurBand => {
    const { canvas, context } = createBuffer(bufferWidth, bufferHeight);
    const blurRadius = band.blurAtReference * blurScale;
    return {
      canvas,
      context,
      mask: createMask(context, bufferHeight, band.opaqueUntil, band.clearFrom),
      filter: `blur(${blurRadius.toFixed(2)}px) ${COLOR_GRADE}`,
      overscan: Math.ceil(blurRadius * 2),
      softener: supportsCanvasFilter(context)
        ? null
        : createBuffer(Math.max(1, Math.round(bufferWidth / band.fallbackDownscale)), Math.max(1, Math.round(bufferHeight / band.fallbackDownscale))),
    };
  });
  return { width, height, bands };
}

/** Miniature/tilt-shift post effect: replaces ctx's content with `src`, blurred towards the top and bottom edges and colour-lifted. */
export function drawTiltShift(ctx: Context2D, src: CanvasImageSource, width: number, height: number): void {
  // The colour grade runs on the output context, the blurs on scratch contexts: each is probed on its own.
  const filterSupported = supportsCanvasFilter(ctx);
  let buffers = buffersByTarget.get(ctx);
  if (!buffers || buffers.width !== width || buffers.height !== height) {
    buffers = createBuffers(width, height);
    buffersByTarget.set(ctx, buffers);
  }

  ctx.globalCompositeOperation = 'copy';
  if (filterSupported) ctx.filter = COLOR_GRADE;
  ctx.drawImage(src, 0, 0, width, height);
  if (filterSupported) ctx.filter = 'none';
  ctx.globalCompositeOperation = 'source-over';

  for (const band of buffers.bands) {
    const { canvas, context, overscan, softener } = band;
    context.globalCompositeOperation = 'copy';
    if (softener) {
      softener.context.globalCompositeOperation = 'copy';
      softener.context.drawImage(src, 0, 0, softener.canvas.width, softener.canvas.height);
      context.drawImage(softener.canvas, 0, 0, canvas.width, canvas.height);
    } else {
      context.filter = band.filter;
      context.drawImage(src, -overscan, -overscan, canvas.width + overscan * 2, canvas.height + overscan * 2);
      context.filter = 'none';
    }
    context.globalCompositeOperation = 'destination-in';
    context.fillStyle = band.mask;
    context.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(canvas, 0, 0, width, height);
  }
}
