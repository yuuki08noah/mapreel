// OWNER: services agent.
import type { LngLat } from '../core/types';

export interface Place {
  name: string;
  /** "Paris, Île-de-France, France" */
  label: string;
  lngLat: LngLat;
  countryCode?: string;
  countryName?: string;
  kind?: string;
}

export async function searchPlaces(_q: string, _opts: { signal?: AbortSignal; near?: LngLat; lang?: string } = {}): Promise<Place[]> {
  throw new Error('not implemented');
}

export async function reverseGeocode(_lngLat: LngLat, _opts: { signal?: AbortSignal; lang?: string } = {}): Promise<Place | null> {
  throw new Error('not implemented');
}
