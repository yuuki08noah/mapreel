// OWNER: services agent. Heavy parsers (exifr, togeojson) must be dynamically imported inside these functions.
import type { LngLat, PhotoRecord } from '../core/types';

export interface ImportedStop {
  name: string;
  lngLat: LngLat;
  photoIds: string[];
  takenAt?: number;
}

/** Reads EXIF GPS/time, makes thumbnails, groups photos taken close together into one stop, orders by time.
 *  Photos without GPS are returned in `unplaced`. Stop names come from reverse geocoding (best effort). */
export async function importPhotos(_files: File[]): Promise<{ stops: ImportedStop[]; photos: PhotoRecord[]; unplaced: PhotoRecord[] }> {
  throw new Error('not implemented');
}

/** GPX / KML / GeoJSON / TCX. Returns stops (waypoints or simplified endpoints) and the raw track per leg. */
export async function importTrack(_file: File): Promise<{ stops: ImportedStop[]; legGeometries: LngLat[][] }> {
  throw new Error('not implemented');
}

/** Parses long Google Maps URLs (/maps/dir/..., /maps/place/..., @lat,lng). Short goo.gl links cannot be resolved client-side: throws a clear Error. */
export async function parseGoogleMapsUrl(_url: string): Promise<Array<{ name: string; lngLat: LngLat | null }>> {
  throw new Error('not implemented');
}

/** Makes a thumbnail Blob (max edge `size`) from an image Blob. */
export async function makeThumb(_blob: Blob, _size = 512): Promise<{ thumb: Blob; width: number; height: number }> {
  throw new Error('not implemented');
}
