// Keeps the audio store in step with the open film: a track the film lets go of is deleted, and comes back if undo
// brings its id back.
import type { AudioRecord } from '../core/types';
import { deleteAudio, getAudio, isAudioUsedByOtherFilm, saveAudio } from './db';

/** Stores a freshly read track and reports whether it may be attached. Resolves false, leaving nothing stored, when
 *  the film it was read for stopped being wanted (closed, swapped, another file picked) in the meantime. */
export async function storeAudioWhileWanted(record: AudioRecord, isStillWanted: () => boolean): Promise<boolean> {
  if (!isStillWanted()) return false;
  await saveAudio(record);
  if (isStillWanted()) return true;
  await deleteAudio(record.id);
  return false;
}

export interface FilmAudioKeeper {
  /** Reports the open film and its audio track; cheap when neither changed. */
  observe(filmId: string | null, audioId: string | null): void;
  /** Resolves once every store change caused by earlier observations is written. */
  settled(): Promise<void>;
}

/** `saveFilm` writes the open film's latest state and resolves true only when that write is confirmed. A track is
 *  deleted after that and never otherwise: a stored film must not point at a track that is already gone. */
export function createFilmAudioKeeper(saveFilm: () => Promise<boolean>): FilmAudioKeeper {
  let openFilmId: string | null = null;
  let openAudioId: string | null = null;
  /** Deleted tracks of the open film, held so undo or redo can restore them. */
  const released = new Map<string, AudioRecord>();
  let queue: Promise<void> = Promise.resolve();

  const enqueue = (job: () => Promise<void>): void => {
    queue = queue.then(job).catch((error: unknown) => console.warn('Audio store upkeep failed', error));
  };

  const release = (audioId: string, filmId: string): void => {
    enqueue(async () => {
      const record = await getAudio(audioId);
      if (!record) return;
      if (!(await saveFilm())) return;
      if (openFilmId === filmId && openAudioId === audioId) return;
      if (await isAudioUsedByOtherFilm(audioId, filmId)) return;
      await deleteAudio(audioId);
      if (openFilmId === filmId) released.set(audioId, record);
    });
  };

  const restore = (audioId: string): void => {
    enqueue(async () => {
      const record = released.get(audioId);
      if (!record) return;
      released.delete(audioId);
      await saveAudio(record);
    });
  };

  return {
    observe(filmId, audioId) {
      if (filmId !== openFilmId) {
        openFilmId = filmId;
        openAudioId = audioId;
        released.clear();
        return;
      }
      if (audioId === openAudioId) return;
      const previousAudioId = openAudioId;
      openAudioId = audioId;
      if (filmId === null) return;
      if (previousAudioId !== null) release(previousAudioId, filmId);
      if (audioId !== null) restore(audioId);
    },
    settled: () => queue,
  };
}
