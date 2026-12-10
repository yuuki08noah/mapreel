import type { PhotoRecord } from '../../core/types';

const urls = new Map<string, string>();

/** Object URL for a photo thumbnail, created once per editor session. */
export function thumbUrl(photo: PhotoRecord): string {
  let url = urls.get(photo.id);
  if (!url) {
    url = URL.createObjectURL(photo.thumb);
    urls.set(photo.id, url);
  }
  return url;
}

export function releaseThumbUrls(): void {
  for (const url of urls.values()) URL.revokeObjectURL(url);
  urls.clear();
}
