import { createContext2D, type Context2D, type RasterImage } from './canvas';

const PREFIX = 'photo:';
const STACK_TAG = 'stack:';
const SINGLE_TAG = 'one:';

const CARD = 56;
const BORDER = 3;
const CARD_RADIUS = 11;
const CARET_WIDTH = 12;
const CARET_HEIGHT = 6;
/** Room around the card for its drop shadow and the tilted card of a stack. */
const MARGIN = 9;

/** Empty pixels under the caret tip; the layer offsets the icon by this so the tip sits just above the stop. */
export const PHOTO_MARKER_BOTTOM_GAP = MARGIN;

/** Map image id for a stop's photo marker. `stacked` hints that the stop has more photos behind the first. */
export function photoImageId(photoId: string, stacked: boolean): string {
  return PREFIX + (stacked ? STACK_TAG : SINGLE_TAG) + photoId;
}

export function parsePhotoImageId(imageId: string): { photoId: string; stacked: boolean } | null {
  if (!imageId.startsWith(PREFIX)) return null;
  const rest = imageId.slice(PREFIX.length);
  if (rest.startsWith(STACK_TAG)) return { photoId: rest.slice(STACK_TAG.length), stacked: true };
  if (rest.startsWith(SINGLE_TAG)) return { photoId: rest.slice(SINGLE_TAG.length), stacked: false };
  return null;
}

function roundedRect(context: Context2D, x: number, y: number, size: number, radius: number): void {
  context.beginPath();
  context.moveTo(x + radius, y);
  context.arcTo(x + size, y, x + size, y + size, radius);
  context.arcTo(x + size, y + size, x, y + size, radius);
  context.arcTo(x, y + size, x, y, radius);
  context.arcTo(x, y, x + size, y, radius);
  context.closePath();
}

/** White-bordered rounded thumbnail with a small pointer, anchored at its bottom centre. */
export function renderPhotoMarker(bitmap: ImageBitmap, stacked: boolean, mapPixelRatio: number): RasterImage {
  const density = Math.min(4, Math.max(1, Math.ceil(mapPixelRatio)));
  const width = CARD + MARGIN * 2;
  const height = CARD + CARET_HEIGHT + MARGIN * 2;
  const context = createContext2D(width * density, height * density);
  context.scale(density, density);

  if (stacked) {
    context.save();
    context.translate(MARGIN + CARD / 2, MARGIN + CARD / 2);
    context.rotate((7 * Math.PI) / 180);
    roundedRect(context, -CARD / 2, -CARD / 2, CARD, CARD_RADIUS);
    context.shadowColor = 'rgba(8, 12, 24, 0.3)';
    context.shadowBlur = 4 * density;
    context.fillStyle = '#e4e9f0';
    context.fill();
    context.restore();
  }

  context.save();
  context.shadowColor = 'rgba(8, 12, 24, 0.42)';
  context.shadowBlur = 6 * density;
  context.shadowOffsetY = 2 * density;
  context.fillStyle = '#ffffff';
  roundedRect(context, MARGIN, MARGIN, CARD, CARD_RADIUS);
  context.fill();
  context.restore();

  const centerX = MARGIN + CARD / 2;
  const caretTop = MARGIN + CARD - 1;
  context.fillStyle = '#ffffff';
  context.beginPath();
  context.moveTo(centerX - CARET_WIDTH / 2, caretTop);
  context.lineTo(centerX, caretTop + CARET_HEIGHT + 1);
  context.lineTo(centerX + CARET_WIDTH / 2, caretTop);
  context.closePath();
  context.fill();

  const inner = CARD - BORDER * 2;
  const crop = Math.min(bitmap.width, bitmap.height);
  context.save();
  roundedRect(context, MARGIN + BORDER, MARGIN + BORDER, inner, CARD_RADIUS - BORDER);
  context.clip();
  context.imageSmoothingQuality = 'high';
  context.drawImage(bitmap, (bitmap.width - crop) / 2, (bitmap.height - crop) / 2, crop, crop, MARGIN + BORDER, MARGIN + BORDER, inner, inner);
  context.restore();

  return { data: context.getImageData(0, 0, width * density, height * density), pixelRatio: density };
}
