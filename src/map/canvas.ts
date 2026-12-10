/** An image ready for `map.addImage(id, image.data, { pixelRatio: image.pixelRatio })`. */
export interface RasterImage {
  data: ImageData;
  pixelRatio: number;
}

export type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export function createContext2D(width: number, height: number): Context2D {
  if (typeof OffscreenCanvas === 'function') {
    const context = new OffscreenCanvas(width, height).getContext('2d');
    if (context) return context;
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('2D canvas is unavailable');
  return context;
}
