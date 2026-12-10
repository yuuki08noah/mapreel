// Moves whole films between IndexedDB and `.mapreel` files.
import type { Film, PhotoRecord } from '../core/types';
import { BackupFileError, compressBackup, decodeBackup, decompressBackup, encodeBackup, withFreshIds } from './backupFormat';
import { deleteAudio, deletePhotos, filmPhotoIds, getAudio, getFilm, getPhoto, saveAudio, saveFilm, savePhotos } from './db';

export { BackupFileError };

export const BACKUP_FILE_EXTENSION = '.mapreel';

/** The stored film with every photo and audio track it uses, as one compressed file. */
export async function exportFilmBackup(filmId: string): Promise<Blob> {
  const film = await getFilm(filmId);
  if (!film) throw new Error(`film ${filmId} is not stored`);
  const [photoRecords, audio] = await Promise.all([
    Promise.all(Array.from(new Set(filmPhotoIds(film)), getPhoto)),
    film.settings.audioId ? getAudio(film.settings.audioId) : undefined,
  ]);
  const photos = photoRecords.filter((photo): photo is PhotoRecord => photo !== undefined);
  return compressBackup(encodeBackup({ film, photos, audio: audio ?? null }));
}

/** Restores a backup file as a new film next to the existing ones and returns it. */
export async function importFilmBackup(file: Blob): Promise<Film> {
  const { film, photos, audio } = withFreshIds(await decodeBackup(await decompressBackup(file)));
  try {
    await savePhotos(photos);
    if (audio) await saveAudio(audio);
    await saveFilm(film);
  } catch (error) {
    // Without the film nothing references this media: take back whatever was written.
    await Promise.allSettled([deletePhotos(photos.map((photo) => photo.id)), audio ? deleteAudio(audio.id) : undefined]);
    throw error;
  }
  return film;
}
