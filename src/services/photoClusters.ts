import type { LngLat } from '../core/types';
import { distanceMeters } from '../core/geo';
import { continuousLongitude, wrapLongitude } from './geometry';

export interface LocatedPhoto {
  id: string;
  lngLat: LngLat;
  takenAt?: number;
}

export interface PhotoCluster {
  /** Mean position of the member photos. */
  lngLat: LngLat;
  photoIds: string[];
  /** Capture time of the earliest member. */
  takenAt?: number;
}

/** Things closer together than this belong to the same stop. */
export const STOP_RADIUS_METERS = 1000;

/** Orders photos by capture time (untimed ones last, in the given order) and groups each run of consecutive photos
 *  that stays within `radiusMeters` of the group's centre. Returning to an earlier place later starts a new group. */
export function clusterPhotos(photos: readonly LocatedPhoto[], radiusMeters = STOP_RADIUS_METERS): PhotoCluster[] {
  const ordered = [...photos].sort((a, b) => {
    const timeA = a.takenAt ?? Infinity;
    const timeB = b.takenAt ?? Infinity;
    return timeA === timeB ? 0 : timeA < timeB ? -1 : 1;
  });

  const clusters: PhotoCluster[] = [];
  for (const photo of ordered) {
    const current = clusters[clusters.length - 1];
    if (current && distanceMeters(current.lngLat, photo.lngLat) <= radiusMeters) {
      const memberCount = current.photoIds.length;
      const longitude = continuousLongitude(photo.lngLat[0], current.lngLat[0]);
      current.lngLat = [
        wrapLongitude((current.lngLat[0] * memberCount + longitude) / (memberCount + 1)),
        (current.lngLat[1] * memberCount + photo.lngLat[1]) / (memberCount + 1),
      ];
      current.photoIds.push(photo.id);
    } else {
      clusters.push({ lngLat: [photo.lngLat[0], photo.lngLat[1]], photoIds: [photo.id], takenAt: photo.takenAt });
    }
  }
  return clusters;
}
