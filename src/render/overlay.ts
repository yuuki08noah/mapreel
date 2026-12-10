// OWNER: render agent. Canvas-2D overlay drawn on top of the map, identical in preview and export.
import type { Film } from '../core/types';
import type { FrameState, Timeline } from '../core/timeline';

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

/** Draws title card, stop caption + flag, stats (distance), photo card, outro recap. */
export function drawOverlay(_ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, _o: OverlayContext): void {
  throw new Error('not implemented');
}

/** Miniature/tilt-shift post effect: draws `src` into ctx with blurred top/bottom bands and a saturation lift. */
export function drawTiltShift(_ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, _src: CanvasImageSource, _width: number, _height: number): void {
  throw new Error('not implemented');
}
