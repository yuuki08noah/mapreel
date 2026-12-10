// OWNER: services agent. IndexedDB persistence (idb-keyval with separate stores).
import type { AudioRecord, Film, PhotoRecord, PhotoResolver } from '../core/types';

export async function listFilms(): Promise<Film[]> { throw new Error('not implemented'); }
export async function getFilm(_id: string): Promise<Film | undefined> { throw new Error('not implemented'); }
export async function saveFilm(_film: Film): Promise<void> { throw new Error('not implemented'); }
export async function deleteFilm(_id: string): Promise<void> { throw new Error('not implemented'); }

export async function savePhotos(_photos: PhotoRecord[]): Promise<void> { throw new Error('not implemented'); }
export async function getPhoto(_id: string): Promise<PhotoRecord | undefined> { throw new Error('not implemented'); }
export async function deletePhotos(_ids: string[]): Promise<void> { throw new Error('not implemented'); }

export async function saveAudio(_a: AudioRecord): Promise<void> { throw new Error('not implemented'); }
export async function getAudio(_id: string): Promise<AudioRecord | undefined> { throw new Error('not implemented'); }

/** Cached ImageBitmap decoding of photo thumbnails (LRU, ~200 entries). */
export const photoBitmap: PhotoResolver = async (_id) => { throw new Error('not implemented'); };
