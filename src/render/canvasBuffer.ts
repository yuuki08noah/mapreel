export type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
export type BufferCanvas = OffscreenCanvas | HTMLCanvasElement;

export interface Buffer2D {
  canvas: BufferCanvas;
  context: Context2D;
}

function offscreenBuffer(width: number, height: number): Buffer2D | null {
  if (typeof OffscreenCanvas === 'undefined') return null;
  try {
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext('2d');
    return context ? { canvas, context } : null;
  } catch {
    return null;
  }
}

/** Scratch surface for cached intermediate drawing: an OffscreenCanvas where the browser gives it a 2D context
 *  (some WebKit builds ship the class without one), otherwise a detached canvas element. */
export function createBuffer(width: number, height: number): Buffer2D {
  const offscreen = offscreenBuffer(width, height);
  if (offscreen) return offscreen;
  if (typeof document === 'undefined') throw new Error('2D canvas context unavailable');
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('2D canvas context unavailable');
  return { canvas, context };
}

/** `filter` is missing per context type on WebKit: a page canvas having it says nothing about an OffscreenCanvas. */
export function supportsCanvasFilter(context: Context2D): boolean {
  return typeof context.filter === 'string';
}
