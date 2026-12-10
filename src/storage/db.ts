// OWNER: services agent. IndexedDB persistence (idb-keyval with separate stores).
import { createStore, del, delMany, get, set, setMany, values } from 'idb-keyval';
import { normalizeFilm } from '../core/defaults';
import type { AudioRecord, Film, PhotoRecord, PhotoResolver } from '../core/types';
import { LruCache } from '../services/lru';

// idb-keyval creates the object store only when the database is first created, so each kind needs its own database.
const filmStore = createStore('mapreel-films', 'films');
const photoStore = createStore('mapreel-photos', 'photos');
const audioStore = createStore('mapreel-audio', 'audio');

// Evicted bitmaps are left to the garbage collector: a renderer may still be drawing them.
const bitmapCache = new LruCache<string, Promise<ImageBitmap | null>>(200);

export async function listFilms(): Promise<Film[]> {
  const films = (await values<Film>(filmStore)).map(normalizeFilm);
  return films.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt);
}

export async function getFilm(id: string): Promise<Film | undefined> {
  const film = await get<Film>(id, filmStore);
  return film && normalizeFilm(film);
}

export async function saveFilm(film: Film): Promise<void> {
  await set(film.id, film, filmStore);
}

/** Photo records a film keeps alive: the photos at its stops and its logo. */
export function filmPhotoIds(film: Film): string[] {
  const photoIds = film.stops.flatMap((stop) => stop.photoIds);
  if (film.settings.logoId) photoIds.push(film.settings.logoId);
  return photoIds;
}

/** Also removes the film's photos and audio unless another film still uses them. Media is touched only once the film is gone. */
export async function deleteFilm(id: string): Promise<void> {
  const films = await values<Film>(filmStore);
  await del(id, filmStore);
  const deleted = films.find((film) => film.id === id);
  if (!deleted) return;

  const photoIdsInUse = new Set<string>();
  let audioInUse = false;
  for (const film of films) {
    if (film.id === id) continue;
    for (const photoId of filmPhotoIds(film)) photoIdsInUse.add(photoId);
    audioInUse ||= film.settings.audioId === deleted.settings.audioId;
  }
  await deletePhotos(filmPhotoIds(deleted).filter((photoId) => !photoIdsInUse.has(photoId)));
  if (deleted.settings.audioId && !audioInUse) await deleteAudio(deleted.settings.audioId);
}

export async function savePhotos(photos: PhotoRecord[]): Promise<void> {
  await setMany(photos.map((photo) => [photo.id, photo]), photoStore);
  for (const photo of photos) bitmapCache.delete(photo.id);
}

export async function getPhoto(id: string): Promise<PhotoRecord | undefined> {
  return get<PhotoRecord>(id, photoStore);
}

export async function deletePhotos(ids: string[]): Promise<void> {
  await delMany(ids, photoStore);
  for (const id of ids) bitmapCache.delete(id);
}

export async function saveAudio(a: AudioRecord): Promise<void> {
  await set(a.id, a, audioStore);
}

export async function getAudio(id: string): Promise<AudioRecord | undefined> {
  return get<AudioRecord>(id, audioStore);
}

export async function deleteAudio(id: string): Promise<void> {
  await del(id, audioStore);
}

export async function isAudioUsedByOtherFilm(audioId: string, filmId: string): Promise<boolean> {
  const films = await values<Film>(filmStore);
  return films.some((film) => film.id !== filmId && film.settings.audioId === audioId);
}

async function decodeThumb(id: string): Promise<ImageBitmap | null> {
  try {
    const photo = await getPhoto(id);
    return photo ? await createImageBitmap(photo.thumb) : null;
  } catch (error) {
    console.warn(`photo ${id}: thumbnail could not be decoded`, error);
    return null;
  }
}

/** Cached ImageBitmap decoding of photo thumbnails (LRU, ~200 entries). Concurrent calls for one id share a decode.
 *  The bitmap is shared: callers must not close it. */
export const photoBitmap: PhotoResolver = (id) => {
  let decoding = bitmapCache.get(id);
  if (!decoding) {
    decoding = decodeThumb(id);
    bitmapCache.set(id, decoding);
  }
  return decoding;
};
