export type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
export type BufferCanvas = OffscreenCanvas | HTMLCanvasElement;

/** Scratch surface for cached intermediate drawing; an OffscreenCanvas where the browser has one. */
export function createBuffer(width: number, height: number): { canvas: BufferCanvas; context: Context2D } {
  let canvas: BufferCanvas;
  if (typeof OffscreenCanvas !== 'undefined') {
    canvas = new OffscreenCanvas(width, height);
  } else {
    canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
  }
  const context = canvas.getContext('2d') as Context2D | null;
  if (!context) throw new Error('2D canvas context unavailable');
  return { canvas, context };
}
