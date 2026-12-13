import type { Vehicle } from '../core/types';
import { createContext2D, type RasterImage } from './canvas';

export type DrawableVehicle = Exclude<Vehicle, 'none'>;

interface VehicleIcon {
  size: number;
  body: string;
  ink?: string;
  accent?: string;
}

const ICONS: Record<DrawableVehicle, VehicleIcon> = {
  plane: {
    size: 48,
    body: 'M24 2Q27 2 27 10V18L45 29V33L27 28V37L33 42V45L24 43L15 45V42L21 37V28L3 33V29L21 18V10Q21 2 24 2Z',
    accent: 'M21 35H27V38H21ZM4 29L8 26.5V31.6L4 32.7ZM44 29L40 26.5V31.6L44 32.7Z',
  },
  train: {
    size: 50,
    body: 'M4 14H25Q31 14 37 21L44 29Q46 33 40 33H4Z M8 33H16V36H8Z M27 33H35V36H27Z',
    ink: 'M7 18H12V23H7Z M15 18H20V23H15Z M23 18H28V23H23Z M31 18Q34 19 38 24H31Z',
    accent: 'M4 26H39L42 29H4Z',
  },
  car: {
    size: 46,
    body: 'M5 23L10 21L15 14Q16 12 20 12H28Q31 12 33 15L38 22L43 24V32H5Z M10 32a5 5 0 1 0 10 0a5 5 0 1 0-10 0M29 32a5 5 0 1 0 10 0a5 5 0 1 0-10 0',
    ink: 'M13 22L18 15H22V22Z M25 15H29L34 22H25Z M12 32a3 3 0 1 0 6 0a3 3 0 1 0-6 0M31 32a3 3 0 1 0 6 0a3 3 0 1 0-6 0',
    accent: 'M5 25H11V28H5Z',
  },
  bus: {
    size: 46,
    body: 'M4 15Q4 11 8 11H36Q40 11 41 16L44 25V33H4Z M8 33a5 5 0 1 0 10 0a5 5 0 1 0-10 0 M30 33a5 5 0 1 0 10 0a5 5 0 1 0-10 0',
    ink: 'M7 15H13V23H7Z M16 15H22V23H16Z M25 15H31V23H25Z M34 15H38L41 23H34Z M10 33a3 3 0 1 0 6 0a3 3 0 1 0-6 0 M32 33a3 3 0 1 0 6 0a3 3 0 1 0-6 0',
    accent: 'M4 25H44V28H4Z',
  },
  boat: {
    size: 46,
    body: 'M5 26H10V16H16V9H23V16H31L37 25H45L36 37H11Z',
    ink: 'M13 19H17V23H13Z M20 19H24V23H20Z M27 19H30L33 23H27Z',
    accent: 'M7 29H42L39 33H9Z M16 9H23V12H16Z',
  },
  balloon: {
    size: 44,
    body: 'M24 3C5 3 5 23 19 34H29C43 23 43 3 24 3Z M19 37H29L28 44H20Z',
    accent: 'M24 3C15 6 16 23 22 34H26C32 23 33 6 24 3Z M19 37H29L28 43H20Z',
  },
  helicopter: {
    size: 48,
    body: 'M3 14H7L11 23H17Q19 17 27 17V13H12V10H44V13H30V17Q40 17 45 28Q46 33 39 33H30V36H40V39H17V36H26V33Q20 33 17 27L3 24Z',
    ink: 'M32 20Q38 21 41 28H32Z',
    accent: 'M3 14H7L9 19H3Z M21 24H28V28H21Z',
  },
  bike: {
    size: 48,
    body: 'M3 32a9 9 0 1 0 18 0a9 9 0 1 0-18 0 M27 32a9 9 0 1 0 18 0a9 9 0 1 0-18 0 M18 18L24 11L32 17H36V21H30L25 18L22 22L28 27L25 35H21L23 29L16 24Z M24 7a4 4 0 1 0 8 0a4 4 0 1 0-8 0',
    ink: 'M6 32a6 6 0 1 0 12 0a6 6 0 1 0-12 0 M30 32a6 6 0 1 0 12 0a6 6 0 1 0-12 0',
    accent: 'M17 19L24 12L28 16L21 23Z',
  },
  walker: {
    size: 40,
    body: 'M22 8a5 5 0 1 0 10 0a5 5 0 1 0-10 0 M22 15H28L33 22H39V27H30L27 23L25 29L32 34V45H26V37L20 33L15 44H8L16 28L19 22L14 24L12 30H7L10 20Z',
    accent: 'M22 15H28L24 28L17 26Z',
  },
};

const PREFIX = 'vehicle:';
const LEFT_PREFIX = 'vehicle:left:';

export function facesLeft(kind: DrawableVehicle, bearing: number): boolean {
  return kind !== 'plane' && kind !== 'balloon' && bearing < 0;
}

export function vehicleImageId(kind: DrawableVehicle, bearing: number): string {
  return (facesLeft(kind, bearing) ? LEFT_PREFIX : PREFIX) + kind;
}

export function parseVehicleImageId(imageId: string): { kind: DrawableVehicle; left: boolean } | null {
  if (!imageId.startsWith(PREFIX)) return null;
  const left = imageId.startsWith(LEFT_PREFIX);
  const kind = imageId.slice(left ? LEFT_PREFIX.length : PREFIX.length);
  return Object.hasOwn(ICONS, kind) ? { kind: kind as DrawableVehicle, left } : null;
}

export function renderVehicleIcon(kind: DrawableVehicle, mapPixelRatio: number, left = false): RasterImage {
  const icon = ICONS[kind];
  const density = Math.min(4, Math.max(2, Math.ceil(mapPixelRatio)));
  const pixels = icon.size * density;
  const context = createContext2D(pixels, pixels);
  if (left) {
    context.translate(pixels, 0);
    context.scale(-1, 1);
  }
  context.scale(pixels / 48, pixels / 48);
  const body = new Path2D(icon.body);
  context.strokeStyle = '#141a2a';
  context.lineWidth = 3.5;
  context.lineJoin = 'round';
  context.stroke(body);
  context.fillStyle = '#fff';
  context.fill(body);
  if (icon.ink) {
    context.fillStyle = '#141a2a';
    context.fill(new Path2D(icon.ink));
  }
  if (icon.accent) {
    context.fillStyle = '#ff5a36';
    context.fill(new Path2D(icon.accent));
  }
  return { data: context.getImageData(0, 0, pixels, pixels), pixelRatio: density };
}
