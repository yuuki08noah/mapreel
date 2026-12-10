import type { Vehicle } from '../core/types';
import { createContext2D, type Context2D, type RasterImage } from './canvas';

export type DrawableVehicle = Exclude<Vehicle, 'none'>;

const ICON_PREFIX = 'vehicle:';
const SHADOW_PREFIX = 'vehicle-shadow:';
const KINDS: DrawableVehicle[] = ['plane', 'car', 'bus', 'train', 'bike', 'walker', 'boat', 'balloon', 'helicopter'];

function idTable(prefix: string): Record<Vehicle, string> {
  return { none: '', ...Object.fromEntries(KINDS.map((kind) => [kind, prefix + kind])) } as Record<Vehicle, string>;
}

/** Precomputed so the per-frame path never concatenates strings. */
export const VEHICLE_IMAGE_ID = idTable(ICON_PREFIX);
export const VEHICLE_SHADOW_IMAGE_ID = idTable(SHADOW_PREFIX);

/** Shapes are authored in a 64-unit box, nose pointing north. */
const DESIGN_SIZE = 64;
/** CSS pixels the 64-unit box covers on the map. Ground vehicles are drawn small in the box, so they are enlarged more. */
const ICON_CSS_SIZE: Record<DrawableVehicle, number> = { plane: 54, car: 70, bus: 62, train: 58, bike: 64, walker: 72, boat: 60, balloon: 52, helicopter: 56 };
const SHADOW_MARGIN_CSS = 6;
const SHADOW_BLUR_CSS = 2.6;
/** Kinds that gain altitude are scaled up to this factor on the map, so they are drawn denser to stay crisp. */
export const MAX_ALTITUDE_SCALE = 1.5;
const AIRBORNE: Partial<Record<DrawableVehicle, true>> = { plane: true, balloon: true, helicopter: true };

const BODY = '#ffffff';
const SHADE = '#dde3ec';
const GLASS = '#33415c';
const INK = '#141a2a';
const ACCENT = '#ff5a36';
const LAMP = '#ffd166';
const ROTOR_DISC = 'rgba(255, 255, 255, 0.24)';
const OUTLINE_WIDTH = 3.2;

/** body: filled and outlined. detail: filled only. ghost: filled only and left out of the shadow. */
interface Part {
  kind: 'body' | 'detail' | 'ghost';
  path: string;
  fill: string;
  /** Also drawn mirrored across the centre line. */
  mirror?: boolean;
}

function ellipse(centerX: number, centerY: number, radiusX: number, radiusY: number): string {
  return `M${centerX - radiusX} ${centerY}a${radiusX} ${radiusY} 0 1 0 ${radiusX * 2} 0a${radiusX} ${radiusY} 0 1 0 ${-radiusX * 2} 0z`;
}

function wedge(centerX: number, centerY: number, radius: number, fromDegrees: number, toDegrees: number): string {
  const from = (fromDegrees * Math.PI) / 180;
  const to = (toDegrees * Math.PI) / 180;
  const startX = centerX + radius * Math.sin(from);
  const startY = centerY - radius * Math.cos(from);
  const endX = centerX + radius * Math.sin(to);
  const endY = centerY - radius * Math.cos(to);
  return `M${centerX} ${centerY}L${startX} ${startY}A${radius} ${radius} 0 0 1 ${endX} ${endY}z`;
}

function bar(centerX: number, centerY: number, length: number, width: number, degrees: number): string {
  const angle = (degrees * Math.PI) / 180;
  const alongX = (Math.sin(angle) * length) / 2;
  const alongY = (-Math.cos(angle) * length) / 2;
  const acrossX = (Math.cos(angle) * width) / 2;
  const acrossY = (Math.sin(angle) * width) / 2;
  return (
    `M${centerX - alongX - acrossX} ${centerY - alongY - acrossY}L${centerX + alongX - acrossX} ${centerY + alongY - acrossY}` +
    `L${centerX + alongX + acrossX} ${centerY + alongY + acrossY}L${centerX - alongX + acrossX} ${centerY - alongY + acrossY}z`
  );
}

const balloonGores: Part[] = [0, 90, 180, 270].map((start) => ({ kind: 'detail', path: wedge(32, 32, 18.4, start, start + 45), fill: ACCENT }));

const SHAPES: Record<DrawableVehicle, Part[]> = {
  plane: [
    { kind: 'body', path: 'M43.2 27.6a2.1 2.1 0 0 1 4.2 0V34h-4.2z', fill: SHADE, mirror: true },
    {
      kind: 'body',
      path: 'M32 4C34.8 4 36 8.5 36 13V24.5L59.5 38.5C61 39.5 60.6 42.6 58.6 42.4L36 38.5 35.2 49.5 44.6 55.2C45.8 56 45.4 58.4 43.8 58.2L33.8 56.6 32 60.5z',
      fill: BODY,
      mirror: true,
    },
    { kind: 'detail', path: 'M29.4 11.8C30 9.2 34 9.2 34.6 11.8 33 11 31 11 29.4 11.8z', fill: GLASS },
    { kind: 'detail', path: 'M31.2 49.5h1.6v8.6h-1.6z', fill: ACCENT },
  ],
  car: [
    { kind: 'body', path: 'M40.4 24.2h2.6a1 1 0 0 1 1 1v1.4a1 1 0 0 1-1 1h-2.6z', fill: BODY, mirror: true },
    { kind: 'body', path: 'M27.5 15.5h9C39.6 15.5 41.5 17.6 41.5 21v23c0 2.8-1.8 4.5-4.5 4.5H27c-2.7 0-4.5-1.7-4.5-4.5V21c0-3.4 1.9-5.5 5-5.5z', fill: BODY },
    { kind: 'detail', path: 'M25.2 25.5c4.2-1.9 9.4-1.9 13.6 0l-1.3 4.8H26.5z', fill: GLASS },
    { kind: 'detail', path: 'M26.9 31.6h10.2v6.6H26.9z', fill: SHADE },
    { kind: 'detail', path: 'M26.8 39.5h10.4l1 3.6c-3.8 1.3-8.6 1.3-12.4 0z', fill: GLASS },
    { kind: 'detail', path: 'M36.6 17.1l2.4.9.6 1.9-3-1.2z', fill: LAMP, mirror: true },
  ],
  bus: [
    { kind: 'body', path: 'M41.3 15.2h2.2a1 1 0 0 1 1 1v1.6a1 1 0 0 1-1 1h-2.2z', fill: BODY, mirror: true },
    { kind: 'body', path: 'M26.5 10h11a4 4 0 0 1 4 4v36a4 4 0 0 1-4 4h-11a4 4 0 0 1-4-4V14a4 4 0 0 1 4-4z', fill: BODY },
    { kind: 'detail', path: 'M25 13.2h14a1.5 1.5 0 0 1 1.5 1.5v2.8h-17v-2.8a1.5 1.5 0 0 1 1.5-1.5z', fill: GLASS },
    { kind: 'detail', path: 'M27 22h10a1.2 1.2 0 0 1 1.2 1.2v6.6A1.2 1.2 0 0 1 37 31H27a1.2 1.2 0 0 1-1.2-1.2v-6.6A1.2 1.2 0 0 1 27 22z', fill: SHADE },
    { kind: 'detail', path: 'M27 36h10a1.2 1.2 0 0 1 1.2 1.2v6.6A1.2 1.2 0 0 1 37 45H27a1.2 1.2 0 0 1-1.2-1.2v-6.6A1.2 1.2 0 0 1 27 36z', fill: SHADE },
    { kind: 'detail', path: 'M24.5 49.4h15v2h-15z', fill: ACCENT },
  ],
  train: [
    { kind: 'body', path: 'M32 5c4.6 0 7.5 4.6 7.5 12v38.5a3 3 0 0 1-3 3h-9a3 3 0 0 1-3-3V17C24.5 9.6 27.4 5 32 5z', fill: BODY },
    { kind: 'detail', path: 'M27.8 14.6c.8-4 7.6-4 8.4 0-2.6-1.3-5.8-1.3-8.4 0z', fill: GLASS },
    { kind: 'detail', path: 'M34.2 22h3v12.4h-3z', fill: SHADE, mirror: true },
    { kind: 'detail', path: 'M34.2 40h3v14h-3z', fill: SHADE, mirror: true },
    { kind: 'detail', path: 'M31 19h2v37.5h-2z', fill: ACCENT },
    { kind: 'detail', path: 'M24.5 36.5h15v1.2h-15z', fill: INK },
  ],
  bike: [
    { kind: 'detail', path: 'M32 9a1.5 1.5 0 0 1 1.5 1.5v11a1.5 1.5 0 0 1-3 0v-11A1.5 1.5 0 0 1 32 9z', fill: INK },
    { kind: 'detail', path: 'M32 40.5a1.5 1.5 0 0 1 1.5 1.5v11.5a1.5 1.5 0 0 1-3 0V42a1.5 1.5 0 0 1 1.5-1.5z', fill: INK },
    { kind: 'detail', path: 'M31.3 20h1.4v24h-1.4z', fill: INK },
    { kind: 'detail', path: 'M24 20.6a1.1 1.1 0 0 1 1.1-1.1h13.8a1.1 1.1 0 0 1 0 2.2H25.1a1.1 1.1 0 0 1-1.1-1.1z', fill: INK },
    { kind: 'body', path: 'M36.6 31l.9-10.2 2.6.2-.5 10.6z', fill: BODY, mirror: true },
    { kind: 'body', path: ellipse(32, 33, 7.8, 5), fill: BODY },
    { kind: 'body', path: ellipse(32, 30.2, 3.9, 4.6), fill: ACCENT },
  ],
  walker: [
    { kind: 'detail', path: ellipse(29.2, 24.6, 2.3, 3.6), fill: INK },
    { kind: 'detail', path: ellipse(34.8, 41, 2.3, 3.6), fill: INK },
    { kind: 'body', path: ellipse(23.4, 29.6, 2.5, 4.2), fill: BODY },
    { kind: 'body', path: ellipse(40.6, 36.2, 2.5, 4.2), fill: BODY },
    { kind: 'body', path: ellipse(32, 33, 9.2, 5.6), fill: BODY },
    { kind: 'body', path: ellipse(32, 32, 4.6, 4.8), fill: ACCENT },
  ],
  boat: [
    { kind: 'body', path: 'M32 5.5c5.5 6.5 9.5 15 9.5 25V51a6 6 0 0 1-6 6h-7a6 6 0 0 1-6-6V30.5c0-10 4-18.5 9.5-25z', fill: BODY },
    { kind: 'detail', path: 'M32 11c3.6 5.2 6.3 12 6.3 19.5V50a3.4 3.4 0 0 1-3.4 3.4h-5.8A3.4 3.4 0 0 1 25.7 50V30.5c0-7.5 2.7-14.3 6.3-19.5z', fill: SHADE },
    { kind: 'body', path: 'M28.2 30h7.6a1.6 1.6 0 0 1 1.6 1.6v11.8a1.6 1.6 0 0 1-1.6 1.6h-7.6a1.6 1.6 0 0 1-1.6-1.6V31.6a1.6 1.6 0 0 1 1.6-1.6z', fill: BODY },
    { kind: 'detail', path: 'M27.9 31.4h8.2v3.4h-8.2z', fill: GLASS },
    { kind: 'detail', path: 'M26.6 49.4h10.8v1.8H26.6z', fill: ACCENT },
  ],
  balloon: [
    { kind: 'body', path: ellipse(32, 32, 19, 19), fill: BODY },
    ...balloonGores,
    { kind: 'body', path: ellipse(32, 32, 4.4, 4.4), fill: BODY },
  ],
  helicopter: [
    { kind: 'detail', path: 'M40 17.5h1.5v17H40z', fill: INK, mirror: true },
    { kind: 'detail', path: 'M24 21h16v1.3H24z', fill: INK },
    { kind: 'detail', path: 'M24 30h16v1.3H24z', fill: INK },
    { kind: 'body', path: 'M30.6 32h2.8l-.6 20.5h-1.6z', fill: BODY },
    { kind: 'body', path: 'M27.5 50.4h9a1.2 1.2 0 0 1 0 2.4h-9a1.2 1.2 0 0 1 0-2.4z', fill: BODY },
    { kind: 'body', path: 'M32 12c4.6 0 7.6 4.4 7.6 10.6 0 6-3 10.6-7.6 12.8-4.6-2.2-7.6-6.8-7.6-12.8C24.4 16.4 27.4 12 32 12z', fill: BODY },
    { kind: 'detail', path: 'M27.2 19.2c.9-4.4 8.7-4.4 9.6 0-3-1.5-6.6-1.5-9.6 0z', fill: GLASS },
    { kind: 'ghost', path: ellipse(32, 24, 23, 23), fill: ROTOR_DISC },
    { kind: 'detail', path: bar(32, 24, 45, 2.2, 38), fill: INK },
    { kind: 'detail', path: bar(32, 24, 45, 2.2, 128), fill: INK },
    { kind: 'body', path: ellipse(32, 24, 2.5, 2.5), fill: ACCENT },
  ],
};

/** Runs `draw` for the part as authored and, when it is mirrored, again flipped across the centre line. */
function eachSide(context: Context2D, part: Part, draw: (path: Path2D) => void): void {
  const path = new Path2D(part.path);
  draw(path);
  if (!part.mirror) return;
  context.save();
  context.translate(DESIGN_SIZE, 0);
  context.scale(-1, 1);
  draw(path);
  context.restore();
}

function drawIcon(kind: DrawableVehicle, density: number): ImageData {
  const pixels = Math.round(ICON_CSS_SIZE[kind] * density);
  const context = createContext2D(pixels, pixels);
  context.scale(pixels / DESIGN_SIZE, pixels / DESIGN_SIZE);
  context.lineJoin = 'round';
  context.lineWidth = OUTLINE_WIDTH;
  context.strokeStyle = INK;
  const parts = SHAPES[kind];
  // Every outline first, then every fill: seams between touching parts end up covered.
  for (const part of parts) {
    if (part.kind === 'body') eachSide(context, part, (path) => context.stroke(path));
  }
  for (const part of parts) {
    context.fillStyle = part.fill;
    eachSide(context, part, (path) => context.fill(path));
  }
  return context.getImageData(0, 0, pixels, pixels);
}

function drawShadow(kind: DrawableVehicle, density: number): ImageData {
  const pixels = Math.round((ICON_CSS_SIZE[kind] + SHADOW_MARGIN_CSS * 2) * density);
  const context = createContext2D(pixels, pixels);
  const unit = (ICON_CSS_SIZE[kind] * density) / DESIGN_SIZE;
  const margin = SHADOW_MARGIN_CSS * density;
  // The silhouette itself is drawn off-canvas; only its blurred shadow lands inside.
  const farAway = pixels * 2;
  context.shadowColor = 'rgba(6, 10, 22, 0.9)';
  context.shadowBlur = SHADOW_BLUR_CSS * density;
  context.shadowOffsetX = farAway;
  context.translate(margin - farAway, margin);
  context.scale(unit, unit);
  context.fillStyle = '#000';
  for (const part of SHAPES[kind]) {
    if (part.kind !== 'ghost') eachSide(context, part, (path) => context.fill(path));
  }
  return context.getImageData(0, 0, pixels, pixels);
}

/** Draws the image for a `vehicle:` / `vehicle-shadow:` id, or null when the id is not one of ours. */
export function renderVehicleImage(imageId: string, mapPixelRatio: number): RasterImage | null {
  const isShadow = imageId.startsWith(SHADOW_PREFIX);
  if (!isShadow && !imageId.startsWith(ICON_PREFIX)) return null;
  const kind = imageId.slice((isShadow ? SHADOW_PREFIX : ICON_PREFIX).length) as DrawableVehicle;
  if (!SHAPES[kind]) return null;
  if (isShadow) {
    const density = Math.max(1, Math.min(4, mapPixelRatio) / 2);
    return { data: drawShadow(kind, density), pixelRatio: density };
  }
  const density = Math.min(4, Math.max(1, mapPixelRatio)) * (AIRBORNE[kind] ? MAX_ALTITUDE_SCALE : 1);
  return { data: drawIcon(kind, density), pixelRatio: density };
}
