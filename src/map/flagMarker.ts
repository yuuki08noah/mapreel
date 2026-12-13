import { createContext2D, type RasterImage } from './canvas';

const flags = import.meta.glob<string>('/node_modules/country-flag-icons/3x2/*.svg', {
  eager: true, exhaustive: true, query: '?url&no-inline', import: 'default',
});

export function flagImageId(countryCode: string | undefined): string | undefined {
  if (countryCode?.length !== 2) return;
  const code = countryCode.toUpperCase();
  if (flags[`/node_modules/country-flag-icons/3x2/${code}.svg`]) return `flag:${code}`;
}

export async function renderFlagMarker(imageId: string, mapPixelRatio: number): Promise<RasterImage> {
  const flag = new Image();
  flag.src = flags[`/node_modules/country-flag-icons/3x2/${imageId.slice(5)}.svg`];
  await flag.decode();
  const density = Math.min(4, Math.max(1, Math.ceil(mapPixelRatio)));
  const width = 28 * density;
  const height = 20 * density;
  const context = createContext2D(width, height);
  context.scale(density, density);
  context.fillStyle = 'rgba(10, 16, 26, 0.8)';
  context.beginPath();
  context.roundRect(0, 0, 28, 20, 4);
  context.fill();
  context.fillStyle = '#fff';
  context.beginPath();
  context.roundRect(1, 1, 26, 18, 3);
  context.fill();
  context.beginPath();
  context.roundRect(2, 2, 24, 16, 2);
  context.clip();
  context.drawImage(flag, 2, 2, 24, 16);
  return { data: context.getImageData(0, 0, width, height), pixelRatio: density };
}
