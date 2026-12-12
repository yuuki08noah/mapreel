import type { Vehicle } from '../core/types';
import { createContext2D, type Context2D, type RasterImage } from './canvas';

export type DrawableVehicle = Exclude<Vehicle, 'none'>;

/** Shapes are authored in a 64-unit box, seen from straight above, nose pointing north. */
export const DESIGN_SIZE = 64;
/** CSS pixels the 64-unit box covers on the map. Ground vehicles are drawn small in the box, so they are enlarged more. */
const ICON_CSS_SIZE: Record<DrawableVehicle, number> = { plane: 54, car: 70, bus: 62, train: 58, bike: 64, walker: 72, boat: 60, balloon: 52, helicopter: 56 };
const SHADOW_MARGIN_CSS = 6;
const SHADOW_BLUR_CSS = 2.6;
/** Kinds that gain altitude are scaled up to this factor on the map, so they are drawn denser to stay crisp. */
export const MAX_ALTITUDE_SCALE = 1.5;
/** A tilted camera squeezes the ground a vehicle stands on; it grows up to this factor to stay readable. */
export const MAX_TILT_SCALE = 1.25;
const AIRBORNE: Partial<Record<DrawableVehicle, true>> = { plane: true, balloon: true, helicopter: true };
/** Transparent atlas pixels around every cell, so neighbours never bleed in when the texture is minified. */
const CELL_GUTTER = 4;

const BODY = '#ffffff';
const SHADE = '#dde3ec';
const GLASS = '#33415c';
const INK = '#141a2a';
const ACCENT = '#ff5a36';
const LAMP = '#ffd166';
const WICKER = '#c98a4b';
const ROTOR_DISC = 'rgba(255, 255, 255, 0.24)';
const OUTLINE_WIDTH = 3.2;
const LIGHT_OUTLINE = '#e7edf2';
const LIGHT_OUTLINE_WIDTH = OUTLINE_WIDTH + 1.8;
/** How far a part's sides are darkened towards the outline colour. */
const WALL_SHADE = 0.24;

/**
 * body: filled and outlined. detail: filled only. ghost: filled only and left out of the shadow.
 *
 * Every part also has a height range, so a tilted camera can show the vehicle as a solid: bodies stand on the
 * ground and rise to the vehicle's body height, details and ghosts lie flat on top of it, unless `floor` / `lift`
 * say otherwise. Seen from straight above the heights collapse and only the top faces remain.
 */
interface Part {
  kind: 'body' | 'detail' | 'ghost';
  path: string;
  fill: string;
  /** Also drawn mirrored across the centre line. */
  mirror?: boolean;
  /** Design units above the ground where the part's sides start. */
  floor?: number;
  /** Design units above the ground of the part's top face. */
  lift?: number;
  /** Colour of the sides; a darker shade of the fill when omitted. */
  wall?: string;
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

/** Height of the main body, which parts without their own `lift` share. */
const BODY_HEIGHT: Record<DrawableVehicle, number> = { plane: 3.5, car: 6.5, bus: 5.5, train: 4.5, bike: 6, walker: 12, boat: 4.5, balloon: 31, helicopter: 10.5 };

const BALLOON_EQUATOR = 19;
const BALLOON_HALF_HEIGHT = 12.4;
const BALLOON_FLOOR = BALLOON_EQUATOR - 12;
const BALLOON_TOP = BALLOON_EQUATOR + 12;
/** The crown is authored this much larger than it appears, because the taper shrinks everything at the balloon's top. */
const BALLOON_END_SCALE = 0.25;

/** Width of the vehicle at a height relative to its drawn outline; only the balloon is not a straight-sided solid. */
const TAPER: Partial<Record<DrawableVehicle, (height: number) => number>> = {
  balloon: (height) => {
    if (height < BALLOON_FLOOR) return 1;
    const offset = (height - BALLOON_EQUATOR) / BALLOON_HALF_HEIGHT;
    return Math.max(BALLOON_END_SCALE, Math.sqrt(Math.max(0, 1 - offset * offset)));
  },
};

const balloonGores: Part[] = [0, 90, 180, 270].map((start) => ({
  kind: 'detail',
  path: wedge(32, 32, 19, start, start + 45),
  fill: ACCENT,
  floor: BALLOON_FLOOR,
  wall: ACCENT,
}));

const BUS_BODY = 'M26.5 10h11a4 4 0 0 1 4 4v36a4 4 0 0 1-4 4h-11a4 4 0 0 1-4-4V14a4 4 0 0 1 4-4z';
const TRAIN_BODY = 'M32 5c4.6 0 7.5 4.6 7.5 12v38.5a3 3 0 0 1-3 3h-9a3 3 0 0 1-3-3V17C24.5 9.6 27.4 5 32 5z';

const SHAPES: Record<DrawableVehicle, Part[]> = {
  plane: [
    { kind: 'body', path: 'M43.2 27.6a2.1 2.1 0 0 1 4.2 0V34h-4.2z', fill: SHADE, mirror: true, lift: 2.6 },
    {
      kind: 'body',
      path: 'M32 4C34.8 4 36 8.5 36 13V24.5L59.5 38.5C61 39.5 60.6 42.6 58.6 42.4L36 38.5 35.2 49.5 44.6 55.2C45.8 56 45.4 58.4 43.8 58.2L33.8 56.6 32 60.5z',
      fill: BODY,
      mirror: true,
      floor: 1.2,
    },
    { kind: 'detail', path: 'M32 4C34.8 4 36 8.5 36 13V38.5L35.2 49.5 33.8 56.6 32 60.5 30.2 56.6 28.8 49.5 28 38.5V13C28 8.5 29.2 4 32 4z', fill: BODY, floor: 3.5, lift: 7.5 },
    { kind: 'detail', path: 'M29.4 11.8C30 9.2 34 9.2 34.6 11.8 33 11 31 11 29.4 11.8z', fill: GLASS, lift: 7.5 },
    { kind: 'detail', path: 'M31.2 49.5h1.6v8.6h-1.6z', fill: ACCENT, floor: 7.5, lift: 15 },
  ],
  car: [
    { kind: 'body', path: 'M40.4 24.2h2.6a1 1 0 0 1 1 1v1.4a1 1 0 0 1-1 1h-2.6z', fill: BODY, mirror: true, floor: 4, lift: 6 },
    { kind: 'body', path: 'M27.5 15.5h9C39.6 15.5 41.5 17.6 41.5 21v23c0 2.8-1.8 4.5-4.5 4.5H27c-2.7 0-4.5-1.7-4.5-4.5V21c0-3.4 1.9-5.5 5-5.5z', fill: BODY },
    { kind: 'detail', path: 'M36.6 17.1l2.4.9.6 1.9-3-1.2z', fill: LAMP, mirror: true },
    { kind: 'detail', path: 'M25.2 25.5c4.2-1.9 9.4-1.9 13.6 0L38.2 43.1c-3.8 1.3-8.6 1.3-12.4 0z', fill: BODY, floor: 6.5, lift: 11, wall: GLASS },
    { kind: 'detail', path: 'M25.2 25.5c4.2-1.9 9.4-1.9 13.6 0l-1.3 4.8H26.5z', fill: GLASS, lift: 11 },
    { kind: 'detail', path: 'M26.9 31.6h10.2v6.6H26.9z', fill: SHADE, lift: 11 },
    { kind: 'detail', path: 'M26.8 39.5h10.4l1 3.6c-3.8 1.3-8.6 1.3-12.4 0z', fill: GLASS, lift: 11 },
  ],
  bus: [
    { kind: 'body', path: BUS_BODY, fill: BODY },
    { kind: 'body', path: 'M41.3 15.2h2.2a1 1 0 0 1 1 1v1.6a1 1 0 0 1-1 1h-2.2z', fill: BODY, mirror: true, floor: 7, lift: 9 },
    { kind: 'body', path: BUS_BODY, fill: BODY, floor: 5.5, lift: 13, wall: GLASS },
    { kind: 'detail', path: 'M25 13.2h14a1.5 1.5 0 0 1 1.5 1.5v2.8h-17v-2.8a1.5 1.5 0 0 1 1.5-1.5z', fill: GLASS, lift: 13 },
    { kind: 'detail', path: 'M27 22h10a1.2 1.2 0 0 1 1.2 1.2v6.6A1.2 1.2 0 0 1 37 31H27a1.2 1.2 0 0 1-1.2-1.2v-6.6A1.2 1.2 0 0 1 27 22z', fill: SHADE, lift: 13 },
    { kind: 'detail', path: 'M27 36h10a1.2 1.2 0 0 1 1.2 1.2v6.6A1.2 1.2 0 0 1 37 45H27a1.2 1.2 0 0 1-1.2-1.2v-6.6A1.2 1.2 0 0 1 27 36z', fill: SHADE, lift: 13 },
    { kind: 'detail', path: 'M24.5 49.4h15v2h-15z', fill: ACCENT, lift: 13 },
  ],
  train: [
    { kind: 'body', path: TRAIN_BODY, fill: BODY },
    { kind: 'body', path: TRAIN_BODY, fill: BODY, floor: 4.5, lift: 11, wall: GLASS },
    { kind: 'detail', path: 'M27.8 14.6c.8-4 7.6-4 8.4 0-2.6-1.3-5.8-1.3-8.4 0z', fill: GLASS, lift: 11 },
    { kind: 'detail', path: 'M34.2 22h3v12.4h-3z', fill: SHADE, mirror: true, lift: 11 },
    { kind: 'detail', path: 'M34.2 40h3v14h-3z', fill: SHADE, mirror: true, lift: 11 },
    { kind: 'detail', path: 'M31 19h2v37.5h-2z', fill: ACCENT, lift: 11 },
    { kind: 'detail', path: 'M24.5 36.5h15v1.2h-15z', fill: INK, lift: 11 },
  ],
  bike: [
    { kind: 'detail', path: 'M31.3 20h1.4v24h-1.4z', fill: INK, floor: 4, lift: 5 },
    { kind: 'detail', path: 'M32 9a1.5 1.5 0 0 1 1.5 1.5v11a1.5 1.5 0 0 1-3 0v-11A1.5 1.5 0 0 1 32 9z', fill: INK, floor: 0, lift: 7 },
    { kind: 'detail', path: 'M32 40.5a1.5 1.5 0 0 1 1.5 1.5v11.5a1.5 1.5 0 0 1-3 0V42a1.5 1.5 0 0 1 1.5-1.5z', fill: INK, floor: 0, lift: 7 },
    { kind: 'detail', path: 'M24 20.6a1.1 1.1 0 0 1 1.1-1.1h13.8a1.1 1.1 0 0 1 0 2.2H25.1a1.1 1.1 0 0 1-1.1-1.1z', fill: INK, floor: 7.5, lift: 8.5 },
    { kind: 'body', path: 'M36.6 31l.9-10.2 2.6.2-.5 10.6z', fill: BODY, mirror: true, floor: 9, lift: 11 },
    { kind: 'body', path: ellipse(32, 33, 7.8, 5), fill: BODY, floor: 6, lift: 12.5 },
    { kind: 'body', path: ellipse(32, 30.2, 3.9, 4.6), fill: ACCENT, floor: 12.5, lift: 17.5 },
  ],
  walker: [
    { kind: 'detail', path: ellipse(29.2, 24.6, 2.3, 3.6), fill: INK, floor: 0, lift: 2.5 },
    { kind: 'detail', path: ellipse(34.8, 41, 2.3, 3.6), fill: INK, floor: 0, lift: 2.5 },
    { kind: 'body', path: ellipse(23.4, 29.6, 2.5, 4.2), fill: BODY, floor: 6, lift: 9 },
    { kind: 'body', path: ellipse(40.6, 36.2, 2.5, 4.2), fill: BODY, floor: 6, lift: 9 },
    { kind: 'body', path: ellipse(32, 33, 9.2, 5.6), fill: BODY, floor: 2.5 },
    { kind: 'body', path: ellipse(32, 32, 4.6, 4.8), fill: ACCENT, floor: 12, lift: 17.5 },
  ],
  boat: [
    { kind: 'body', path: 'M32 5.5c5.5 6.5 9.5 15 9.5 25V51a6 6 0 0 1-6 6h-7a6 6 0 0 1-6-6V30.5c0-10 4-18.5 9.5-25z', fill: BODY },
    { kind: 'detail', path: 'M32 11c3.6 5.2 6.3 12 6.3 19.5V50a3.4 3.4 0 0 1-3.4 3.4h-5.8A3.4 3.4 0 0 1 25.7 50V30.5c0-7.5 2.7-14.3 6.3-19.5z', fill: SHADE },
    { kind: 'detail', path: 'M26.6 49.4h10.8v1.8H26.6z', fill: ACCENT },
    { kind: 'body', path: 'M28.2 30h7.6a1.6 1.6 0 0 1 1.6 1.6v11.8a1.6 1.6 0 0 1-1.6 1.6h-7.6a1.6 1.6 0 0 1-1.6-1.6V31.6a1.6 1.6 0 0 1 1.6-1.6z', fill: BODY, floor: 4.5, lift: 9.5, wall: GLASS },
    { kind: 'detail', path: 'M27.9 31.4h8.2v3.4h-8.2z', fill: GLASS, lift: 9.5 },
  ],
  balloon: [
    { kind: 'body', path: 'M29.4 29.4h5.2v5.2h-5.2z', fill: WICKER, floor: 0, lift: 3.5 },
    { kind: 'body', path: ellipse(32, 32, 19, 19), fill: BODY, floor: BALLOON_FLOOR, wall: BODY },
    ...balloonGores,
    { kind: 'body', path: ellipse(32, 32, 4.4 / BALLOON_END_SCALE, 4.4 / BALLOON_END_SCALE), fill: BODY, floor: BALLOON_TOP, lift: BALLOON_TOP + 0.5 },
  ],
  helicopter: [
    { kind: 'detail', path: 'M40 17.5h1.5v17H40z', fill: INK, mirror: true, floor: 0, lift: 1.2 },
    { kind: 'detail', path: 'M24 21h16v1.3H24z', fill: INK, floor: 1.2, lift: 2 },
    { kind: 'detail', path: 'M24 30h16v1.3H24z', fill: INK, floor: 1.2, lift: 2 },
    { kind: 'body', path: 'M30.6 32h2.8l-.6 20.5h-1.6z', fill: BODY, floor: 5, lift: 7.5 },
    { kind: 'body', path: 'M27.5 50.4h9a1.2 1.2 0 0 1 0 2.4h-9a1.2 1.2 0 0 1 0-2.4z', fill: BODY, floor: 6.5, lift: 8.5 },
    { kind: 'body', path: 'M32 12c4.6 0 7.6 4.4 7.6 10.6 0 6-3 10.6-7.6 12.8-4.6-2.2-7.6-6.8-7.6-12.8C24.4 16.4 27.4 12 32 12z', fill: BODY, floor: 2 },
    { kind: 'detail', path: 'M27.2 19.2c.9-4.4 8.7-4.4 9.6 0-3-1.5-6.6-1.5-9.6 0z', fill: GLASS },
    { kind: 'ghost', path: ellipse(32, 24, 23, 23), fill: ROTOR_DISC, lift: 14 },
    { kind: 'detail', path: bar(32, 24, 45, 2.2, 38), fill: INK, lift: 14 },
    { kind: 'detail', path: bar(32, 24, 45, 2.2, 128), fill: INK, lift: 14 },
    { kind: 'body', path: ellipse(32, 24, 2.5, 2.5), fill: ACCENT, floor: 10.5, lift: 14.5 },
  ],
};

type SolidPart = Part & { floor: number; lift: number };

function solidParts(kind: DrawableVehicle): SolidPart[] {
  const bodyHeight = BODY_HEIGHT[kind];
  return SHAPES[kind].map((part) => {
    const lift = part.lift ?? bodyHeight;
    return { ...part, lift, floor: part.floor ?? (part.kind === 'body' ? 0 : lift) };
  });
}

function wallColor(part: Part): string {
  if (part.wall) return part.wall;
  const channel = (offset: number): number => {
    const fill = Number.parseInt(part.fill.slice(offset, offset + 2), 16);
    const ink = Number.parseInt(INK.slice(offset, offset + 2), 16);
    return Math.round(fill + (ink - fill) * WALL_SHADE);
  };
  return `rgb(${channel(1)}, ${channel(3)}, ${channel(5)})`;
}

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

/** The parts' silhouettes grown by the outline, all in the outline colour: stacked under the walls it outlines the solid. */
function drawInk(context: Context2D, parts: readonly Part[], lightOutline = false): void {
  if (lightOutline) {
    context.save();
    context.strokeStyle = LIGHT_OUTLINE;
    context.lineWidth = LIGHT_OUTLINE_WIDTH;
    for (const part of parts) eachSide(context, part, (path) => context.stroke(path));
    context.restore();
  }
  context.fillStyle = INK;
  for (const part of parts) {
    eachSide(context, part, (path) => {
      context.stroke(path);
      context.fill(path);
    });
  }
}

function drawWalls(context: Context2D, parts: readonly Part[]): void {
  for (const part of parts) {
    context.fillStyle = wallColor(part);
    eachSide(context, part, (path) => context.fill(path));
  }
}

function drawTops(context: Context2D, parts: readonly Part[]): void {
  context.save();
  context.strokeStyle = LIGHT_OUTLINE;
  context.lineWidth = LIGHT_OUTLINE_WIDTH;
  for (const part of parts) {
    if (part.kind === 'body') eachSide(context, part, (path) => context.stroke(path));
  }
  context.restore();
  // Every outline first, then every fill: seams between touching parts end up covered.
  for (const part of parts) {
    if (part.kind === 'body') eachSide(context, part, (path) => context.stroke(path));
  }
  for (const part of parts) {
    context.fillStyle = part.fill;
    eachSide(context, part, (path) => context.fill(path));
  }
}

/** One image of the stack that builds a vehicle; repeated between `from` and `to` when those differ. */
export interface VehicleSlice {
  /** Atlas cell, counted row by row. */
  cell: number;
  /** Design units above the ground. */
  from: number;
  to: number;
}

export interface VehicleSprite {
  /** Square cells in a grid, each showing the whole design box. */
  atlas: Context2D['canvas'];
  columns: number;
  rows: number;
  /** Part of a cell's edge that is gutter, on each side. */
  gutter: number;
  /** CSS pixels the design box covers on the map at size 1. */
  cssSize: number;
  /** Bottom to top; drawn in this order the upper slices cover the lower ones. */
  slices: VehicleSlice[];
  /** Width at a height relative to the drawn outline; null for straight-sided vehicles. */
  taper: ((height: number) => number) | null;
  /** Blurred ground shadow, with a margin for the blur around the design box. */
  shadow: Context2D['canvas'];
  shadowCssSize: number;
  /** Map pixel ratio the images were drawn for. */
  pixelRatio: number;
}

function drawShadow(kind: DrawableVehicle, density: number): Context2D['canvas'] {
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
  return context.canvas;
}

/**
 * Draws a vehicle as a stack of horizontal slices. For every height range between two part edges there is one image
 * of the sides, and for every height where parts end, one of their top faces. Underneath all of them goes the same
 * stack in the outline colour and a little wider, which is what outlines the solid as a whole; a part that starts
 * above the ground gets one such slice at its foot as well, so it is outlined against what it stands on.
 */
export function buildVehicleSprite(kind: DrawableVehicle, mapPixelRatio: number): VehicleSprite {
  const parts = solidParts(kind);
  const levels = [...new Set([0, ...parts.flatMap((part) => [part.floor, part.lift])])].sort((a, b) => a - b);

  const cells: ((context: Context2D) => void)[] = [];
  const outline: VehicleSlice[] = [];
  const solid: VehicleSlice[] = [];
  const add = (target: VehicleSlice[], from: number, to: number, draw: (context: Context2D) => void): void => {
    target.push({ cell: cells.length, from, to });
    cells.push(draw);
  };
  let below = levels[0];
  for (const level of levels) {
    const standing = level > below ? parts.filter((part) => part.lift > part.floor && part.floor <= below && part.lift >= level) : [];
    if (standing.length > 0) {
      const outlined = standing.filter((part) => part.kind === 'body');
      const foot = below;
      const starting = outlined.filter((part) => part.floor === foot && foot > 0);
      if (outlined.length > 0) add(outline, foot, level, (context) => drawInk(context, outlined, true));
      if (starting.length > 0) add(solid, foot, foot, (context) => drawInk(context, starting));
      add(solid, foot, level, (context) => drawWalls(context, standing));
    }
    const ending = parts.filter((part) => part.lift === level);
    if (ending.length > 0) add(solid, level, level, (context) => drawTops(context, ending));
    below = level;
  }
  const slices = [...outline, ...solid];

  const density = Math.min(4, Math.max(1, mapPixelRatio)) * (AIRBORNE[kind] ? MAX_ALTITUDE_SCALE : 1) * MAX_TILT_SCALE;
  const inner = Math.round(ICON_CSS_SIZE[kind] * density);
  const cellPixels = inner + CELL_GUTTER * 2;
  const columns = Math.ceil(Math.sqrt(cells.length));
  const rows = Math.ceil(cells.length / columns);
  const context = createContext2D(columns * cellPixels, rows * cellPixels);
  context.lineJoin = 'round';
  context.lineWidth = OUTLINE_WIDTH;
  context.strokeStyle = INK;
  cells.forEach((draw, index) => {
    context.save();
    context.translate((index % columns) * cellPixels + CELL_GUTTER, Math.floor(index / columns) * cellPixels + CELL_GUTTER);
    context.scale(inner / DESIGN_SIZE, inner / DESIGN_SIZE);
    draw(context);
    context.restore();
  });

  return {
    atlas: context.canvas,
    columns,
    rows,
    gutter: CELL_GUTTER / cellPixels,
    cssSize: ICON_CSS_SIZE[kind],
    slices,
    taper: TAPER[kind] ?? null,
    shadow: drawShadow(kind, Math.max(1, Math.min(4, mapPixelRatio) / 2)),
    shadowCssSize: ICON_CSS_SIZE[kind] + SHADOW_MARGIN_CSS * 2,
    pixelRatio: mapPixelRatio,
  };
}

const ICON_PREFIX = 'vehicle:';
/** Opacity of the ground shadow under a vehicle on the ground, the same as the 3D vehicle's. */
const ICON_SHADOW_OPACITY = 0.55;
/** Copies of a tapering slice stacked to show its widest outline from above, as the 3D vehicle does with no tilt. */
const ICON_TAPER_STEPS = 24;

/** Map image id of the flat icon for a vehicle kind. */
export function vehicleImageId(kind: DrawableVehicle): string {
  return ICON_PREFIX + kind;
}

export function parseVehicleImageId(imageId: string): DrawableVehicle | null {
  if (!imageId.startsWith(ICON_PREFIX)) return null;
  const kind = imageId.slice(ICON_PREFIX.length);
  return Object.hasOwn(ICON_CSS_SIZE, kind) ? (kind as DrawableVehicle) : null;
}

/** The vehicle as seen from straight above over its ground shadow, nose north, for a plain symbol layer. */
export function renderVehicleIcon(kind: DrawableVehicle, mapPixelRatio: number): RasterImage {
  const sprite = buildVehicleSprite(kind, mapPixelRatio);
  const density = Math.min(4, Math.max(1, Math.ceil(mapPixelRatio)));
  const pixels = Math.ceil(sprite.shadowCssSize * density);
  const context = createContext2D(pixels, pixels);
  context.globalAlpha = ICON_SHADOW_OPACITY;
  context.drawImage(sprite.shadow, 0, 0, pixels, pixels);
  context.globalAlpha = 1;

  const { atlas, columns, gutter, taper } = sprite;
  const cellPixels = atlas.width / columns;
  const gutterPixels = gutter * cellPixels;
  const inner = cellPixels - gutterPixels * 2;
  const middle = pixels / 2;
  const drawnSize = sprite.cssSize * density;
  for (const slice of sprite.slices) {
    // Sides have no height seen from above; only a tapering solid shows its widest slice through them.
    const steps = slice.to > slice.from ? (taper ? ICON_TAPER_STEPS : -1) : 0;
    const column = slice.cell % columns;
    const row = (slice.cell - column) / columns;
    for (let step = 0; step <= steps; step++) {
      const height = steps > 0 ? slice.from + ((slice.to - slice.from) * step) / steps : slice.to;
      const size = drawnSize * (taper ? taper(height) : 1);
      context.drawImage(atlas, column * cellPixels + gutterPixels, row * cellPixels + gutterPixels, inner, inner, middle - size / 2, middle - size / 2, size, size);
    }
  }
  return { data: context.getImageData(0, 0, pixels, pixels), pixelRatio: density };
}
