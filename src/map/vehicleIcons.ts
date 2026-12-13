import type { Vehicle } from '../core/types';
import { createContext2D, type RasterImage } from './canvas';

export type DrawableVehicle = Exclude<Vehicle, 'none'>;

interface VehicleIcon {
  size: number;
  body: string;
  ink?: string;
  accent?: string;
}

// Each 48×48 silhouette faces north so its nose follows the projected route tangent.
const ICONS: Record<DrawableVehicle, VehicleIcon> = {
  plane: {
    size: 48,
    body: 'M24 2Q27 2 27 10V18L45 29V33L27 28V37L33 42V45L24 43L15 45V42L21 37V28L3 33V29L21 18V10Q21 2 24 2Z',
    ink: 'M22 9Q24 6 26 9V10.5Q24 9 22 10.5Z',
    accent: 'M21 35H27V38H21ZM4 29L8 26.5V31.6L4 32.7ZM44 29L40 26.5V31.6L44 32.7Z',
  },
  train: {
    size: 54,
    body: 'M24 2C28 2 31 8 31 14V24Q31 26 29 26H19Q17 26 17 24V14C17 8 20 2 24 2Z M19 28H29Q31 28 31 30V43Q31 45 29 45H19Q17 45 17 43V30Q17 28 19 28Z',
    ink: 'M19 12Q24 5 29 12L28 15Q24 13 20 15Z M21 18H27V20H21Z M21 32H27V34H21Z M21 36H27V38H21Z',
    accent: 'M17 15H19V24H17Z M29 15H31V24H29Z M17 30H19V43H17Z M29 30H31V43H29Z',
  },
  car: {
    size: 44,
    body: 'M13 13Q13 5 19 5H29Q35 5 35 13V17H38V20H35V38Q35 43 30 43H18Q13 43 13 38V20H10V17H13Z',
    ink: 'M15 15Q24 11 33 15L30 21H18Z M15 19L17 23V30L15 33Z M33 19L31 23V30L33 33Z M18 32H30L32 36Q24 38 16 36Z',
    accent: 'M15 39H20V42H16Z M28 39H33L32 42H28Z',
  },
  bus: {
    size: 48,
    body: 'M14 8Q14 4 18 4H30Q34 4 34 8V10H37V13H34V41Q34 44 31 44H17Q14 44 14 41V13H11V10H14Z',
    ink: 'M16 8Q24 6 32 8V13H16Z M20 18H28V20H20Z M20 22H28V24H20Z M20 30H28V34H20Z',
    accent: 'M14 15H16V37H14Z M32 15H34V37H32Z M17 39H31V42H17Z',
  },
  boat: {
    size: 48,
    body: 'M24 3Q36 13 36 27L34 41Q34 44 30 44H18Q14 44 14 41L12 27Q12 13 24 3Z',
    ink: 'M16 22L24 18L32 22V26L24 23L16 26Z M17 28H19V36H17Z M29 28H31V36H29Z',
    accent: 'M24 9L27 15H21Z M21 27H27V34H21Z M17 38H31V41H17Z',
  },
  balloon: {
    size: 42,
    body: 'M24 4A20 20 0 1 1 24 44A20 20 0 1 1 24 4Z',
    ink: 'M24 19A5 5 0 1 1 24 29A5 5 0 1 1 24 19Z',
    accent: 'M22 19L16.35 5.52A20 20 0 0 1 31.65 5.52L26 19Z M29 22L42.48 16.35A20 20 0 0 1 42.48 31.65L29 26Z M26 29L31.65 42.48A20 20 0 0 1 16.35 42.48L22 29Z M19 26L5.52 31.65A20 20 0 0 1 5.52 16.35L19 22Z',
  },
  helicopter: {
    size: 50,
    body: 'M24 6C32 6 34 22 27 29L26 39H31V42H26L25 45H23L22 42H17V39H22L21 29C14 22 16 6 24 6Z M6 6L8 4L42 32L40 34Z M6 32L40 4L42 6L8 34Z',
    ink: 'M19 14Q24 5 29 14L24 12Z M8 7L9 6L40 31L39 32Z M8 31L39 6L40 7L9 32Z',
    accent: 'M21 19A3 3 0 1 1 27 19A3 3 0 1 1 21 19Z M22 35H26V38H22Z',
  },
  bike: {
    size: 44,
    body: 'M22 4H26V13H36V17H34V26Q34 31 26 33V44H22V33Q14 31 14 26V17H12V13H22Z',
    ink: 'M23 5H25V14H23Z M18 16H30V18H18Z M17 18H20V24L17 26Z M28 18H31V26L28 24Z M23 33H25V43H23Z',
    accent: 'M24 15C30 15 30 24 24 26C18 24 18 15 24 15Z',
  },
  walker: {
    size: 38,
    body: 'M26 17V9Q26 5 31 6Q34 7 32 18L38 21L41 30Q40 34 36 32L32 27L28 31H22L21 39Q19 43 15 40L16 30L10 26L7 16Q9 12 13 15L16 20L21 17Z',
    ink: 'M16 20Q24 10 32 20V26Q24 34 16 26Z',
    accent: 'M18 22A6 6 0 1 1 30 22A6 6 0 1 1 18 22Z M20 17Q24 10 28 17Z',
  },
};

const PREFIX = 'vehicle:';

export function vehicleImageId(kind: DrawableVehicle): string {
  return PREFIX + kind;
}

export function parseVehicleImageId(imageId: string): DrawableVehicle | null {
  if (!imageId.startsWith(PREFIX)) return null;
  const kind = imageId.slice(PREFIX.length);
  return Object.hasOwn(ICONS, kind) ? (kind as DrawableVehicle) : null;
}

export function renderVehicleIcon(kind: DrawableVehicle, mapPixelRatio: number): RasterImage {
  const icon = ICONS[kind];
  const density = Math.min(4, Math.max(2, Math.ceil(mapPixelRatio)));
  const pixels = icon.size * density;
  const context = createContext2D(pixels, pixels);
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
