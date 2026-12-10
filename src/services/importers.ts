// OWNER: services agent. Heavy parsers (exifr, togeojson) must be dynamically imported inside these functions.
import type { parse as parseExifTags } from 'exifr';
import type { GeoJSON } from 'geojson';
import type { LngLat, PhotoRecord } from '../core/types';
import { reverseGeocode, type Place } from './geocode';
import { coordinateLabel } from './geometry';
import { parseGoogleMapsLink } from './googleMapsUrl';
import { clusterPhotos, type LocatedPhoto } from './photoClusters';
import { stopsFromGeoJson } from './trackStops';

export interface ImportedStop {
  name: string;
  lngLat: LngLat;
  photoIds: string[];
  takenAt?: number;
  countryCode?: string;
  countryName?: string;
}

type ExifParser = typeof parseExifTags;

const EXIF_TAGS = ['DateTimeOriginal', 'CreateDate', 'GPSLatitude', 'GPSLatitudeRef', 'GPSLongitude', 'GPSLongitudeRef'];
const IMAGE_FILE_NAME = /\.(?:jpe?g|png|webp|avif|heic|heif)$/i;
/** Full-size decodes held in memory at once. */
const PHOTO_CONCURRENCY = 3;
const THUMB_QUALITY = 0.82;

/** Reverse geocoding runs at one request per second; past this the remaining stops keep coordinate names. */
const NAMING_BUDGET_MS = 20_000;
const NAMING_CONCURRENCY = 4;
/** Stops in the same ~5 km cell share one lookup: the answer is city-level anyway. */
const NAMING_CELLS_PER_DEGREE = 20;

async function mapWithLimit<Item, Result>(items: readonly Item[], limit: number, mapper: (item: Item) => Promise<Result>): Promise<Result[]> {
  const results = new Array<Result>(items.length);
  let nextIndex = 0;
  const worker = async (): Promise<void> => {
    while (nextIndex < items.length) {
      const index = nextIndex++;
      results[index] = await mapper(items[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/** Fills in every stop whose name is empty. A city that holds a single stop names it; stops sharing a city get the
 *  finer place name so they stay distinguishable. Lookups that fail or run out of time leave a coordinate name. */
async function nameStops(stops: ImportedStop[]): Promise<void> {
  const cells = new Map<string, ImportedStop[]>();
  for (const stop of stops) {
    if (stop.name) continue;
    const cellKey = `${Math.round(stop.lngLat[0] * NAMING_CELLS_PER_DEGREE)},${Math.round(stop.lngLat[1] * NAMING_CELLS_PER_DEGREE)}`;
    const members = cells.get(cellKey);
    if (members) members.push(stop);
    else cells.set(cellKey, [stop]);
  }
  if (cells.size === 0) return;

  const groups = [...cells.values()];
  const deadline = AbortSignal.timeout(NAMING_BUDGET_MS);
  const places = await mapWithLimit(groups, NAMING_CONCURRENCY, async (members): Promise<Place | null> => {
    try {
      return await reverseGeocode(members[0].lngLat, { signal: deadline });
    } catch {
      return null;
    }
  });

  const stopsPerCity = new Map<string, number>();
  places.forEach((place, index) => {
    if (place?.locality) stopsPerCity.set(place.locality, (stopsPerCity.get(place.locality) ?? 0) + groups[index].length);
  });
  places.forEach((place, index) => {
    const cityIsUnique = place?.locality !== undefined && stopsPerCity.get(place.locality) === 1;
    for (const stop of groups[index]) {
      stop.name = (cityIsUnique ? place?.locality : place?.name) || coordinateLabel(stop.lngLat);
      stop.countryCode = place?.countryCode;
      stop.countryName = place?.countryName;
    }
  });
}

type ThumbType = 'image/webp' | 'image/jpeg';
let thumbTypeDetection: Promise<ThumbType> | undefined;

function createCanvas(width: number, height: number): OffscreenCanvas | HTMLCanvasElement {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(width, height);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function encodeCanvas(canvas: OffscreenCanvas | HTMLCanvasElement, type: ThumbType): Promise<Blob> {
  if ('convertToBlob' in canvas) return canvas.convertToBlob({ type, quality: THUMB_QUALITY });
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('thumbnail encoding failed'))), type, THUMB_QUALITY);
  });
}

/** Safari cannot encode WebP and silently returns PNG instead; probe once and use JPEG there. */
async function detectThumbType(): Promise<ThumbType> {
  const canvas = createCanvas(1, 1);
  // Chromium refuses to encode a canvas that never had a rendering context.
  canvas.getContext('2d');
  const probe = await encodeCanvas(canvas, 'image/webp');
  return probe.type === 'image/webp' ? 'image/webp' : 'image/jpeg';
}

/** Makes a thumbnail Blob (max edge `size`) from an image Blob. `width`/`height` are the source image's
 *  pixel size after applying its EXIF orientation. */
export async function makeThumb(blob: Blob, size = 512): Promise<{ thumb: Blob; width: number; height: number }> {
  const [bitmap, thumbType] = await Promise.all([
    createImageBitmap(blob, { imageOrientation: 'from-image' }),
    (thumbTypeDetection ??= detectThumbType()),
  ]);
  try {
    const scale = Math.min(1, size / Math.max(bitmap.width, bitmap.height));
    const canvas = createCanvas(Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)));
    const context = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null;
    if (!context) throw new Error('2d canvas unavailable');
    if (thumbType === 'image/jpeg') {
      // JPEG has no alpha: transparent pixels would turn black.
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
    }
    context.imageSmoothingQuality = 'high';
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return { thumb: await encodeCanvas(canvas, thumbType), width: bitmap.width, height: bitmap.height };
  } finally {
    bitmap.close();
  }
}

async function readPhoto(file: File, parseExif: ExifParser): Promise<PhotoRecord | null> {
  const [thumbnail, tags] = await Promise.all([
    makeThumb(file).catch(() => null),
    parseExif(file, EXIF_TAGS).catch(() => undefined),
  ]);
  // Not decodable in this browser (HEIC outside Safari, damaged file): there is nothing to show.
  if (!thumbnail) return null;

  const photo: PhotoRecord = { id: crypto.randomUUID(), blob: file, ...thumbnail, name: file.name };
  const latitude: unknown = tags?.latitude;
  const longitude: unknown = tags?.longitude;
  // 0,0 is what cameras write without a GPS fix.
  if (typeof latitude === 'number' && typeof longitude === 'number' && Number.isFinite(latitude) && Number.isFinite(longitude) && (latitude !== 0 || longitude !== 0)) {
    photo.lngLat = [longitude, latitude];
  }
  const taken: unknown = tags?.DateTimeOriginal ?? tags?.CreateDate;
  if (taken instanceof Date && !Number.isNaN(taken.getTime())) photo.takenAt = taken.getTime();
  return photo;
}

/** Reads EXIF GPS/time, makes thumbnails, groups photos taken close together into one stop, orders by time.
 *  `photos` holds the placed photos (the ones the stops reference); photos without GPS are returned in `unplaced`.
 *  Stop names come from reverse geocoding (best effort). Files the browser cannot decode are skipped. */
export async function importPhotos(files: File[]): Promise<{ stops: ImportedStop[]; photos: PhotoRecord[]; unplaced: PhotoRecord[] }> {
  const images = files.filter((file) => file.type.startsWith('image/') || IMAGE_FILE_NAME.test(file.name));
  if (images.length === 0) return { stops: [], photos: [], unplaced: [] };

  const { parse } = await import('exifr');
  const loaded = await mapWithLimit(images, PHOTO_CONCURRENCY, (file) => readPhoto(file, parse));
  const photos: PhotoRecord[] = [];
  const unplaced: PhotoRecord[] = [];
  const located: LocatedPhoto[] = [];
  for (const photo of loaded) {
    if (!photo) continue;
    if (photo.lngLat) {
      photos.push(photo);
      located.push({ id: photo.id, lngLat: photo.lngLat, takenAt: photo.takenAt });
    } else {
      unplaced.push(photo);
    }
  }
  if (photos.length === 0 && unplaced.length === 0) {
    throw new Error('사진을 읽을 수 없습니다. JPEG, PNG, WebP 파일을 사용하세요.');
  }

  const stops: ImportedStop[] = clusterPhotos(located).map((cluster) => ({ ...cluster, name: '' }));
  await nameStops(stops);
  const stopOrder = new Map<string, number>();
  for (const stop of stops) for (const photoId of stop.photoIds) stopOrder.set(photoId, stopOrder.size);
  photos.sort((a, b) => (stopOrder.get(a.id) as number) - (stopOrder.get(b.id) as number));
  unplaced.sort((a, b) => (a.takenAt ?? Infinity) - (b.takenAt ?? Infinity) || 0);
  return { stops, photos, unplaced };
}

async function readTrackFile(file: File): Promise<GeoJSON> {
  const text = (await file.text()).trim();
  if (text.startsWith('{') || text.startsWith('[')) {
    try {
      return JSON.parse(text) as GeoJSON;
    } catch {
      throw new Error('GeoJSON 파일을 읽을 수 없습니다.');
    }
  }
  const xml = new DOMParser().parseFromString(text, 'application/xml');
  if (xml.getElementsByTagName('parsererror').length === 0) {
    const { gpx, kml, tcx } = await import('@tmcw/togeojson');
    switch (xml.documentElement.localName.toLowerCase()) {
      case 'gpx':
        return gpx(xml);
      case 'kml':
        return kml(xml, { skipNullGeometry: true }) as GeoJSON;
      case 'trainingcenterdatabase':
        return tcx(xml);
      default:
        break;
    }
  }
  throw new Error('지원하지 않는 파일입니다. GPX, KML, TCX, GeoJSON 파일을 사용하세요.');
}

/** GPX / KML / GeoJSON / TCX. Returns stops (waypoints, plus track endpoints no waypoint covers) and the track per leg.
 *  `legGeometries[i]` runs from stop i to stop i + 1; it is `[]` where the file has no track between them (route that leg). */
export async function importTrack(file: File): Promise<{ stops: ImportedStop[]; legGeometries: LngLat[][] }> {
  const imported = stopsFromGeoJson(await readTrackFile(file));
  if (imported.stops.length === 0) throw new Error('파일에 경로나 지점이 없습니다.');
  await nameStops(imported.stops);
  return imported;
}

/** Parses long Google Maps URLs (/maps/dir/..., /maps/place/..., @lat,lng, ?q=, ?saddr=&daddr=).
 *  `lngLat` is null when the link only carries a name: geocode `name` then.
 *  Short goo.gl links cannot be resolved client-side: throws a clear Error (Korean, user-facing), as for any link without a place. */
export async function parseGoogleMapsUrl(url: string): Promise<Array<{ name: string; lngLat: LngLat | null }>> {
  return parseGoogleMapsLink(url);
}
