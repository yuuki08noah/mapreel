import { describe, expect, it } from 'vitest';
import { newFilm } from '../core/defaults';
import type { AudioRecord, Film, PhotoRecord } from '../core/types';
import { BackupFileError, compressBackup, decodeBackup, decompressBackup, encodeBackup, withFreshIds, type FilmBackup } from './backupFormat';
import { backupFileErrors } from './messages';

const bytesOf = async (blob: Blob): Promise<number[]> => Array.from(new Uint8Array(await blob.arrayBuffer()));

function photo(id: string, original: number[], thumbnail: number[]): PhotoRecord {
  return {
    id,
    blob: new Blob([new Uint8Array(original)], { type: 'image/jpeg' }),
    thumb: new Blob([new Uint8Array(thumbnail)], { type: 'image/webp' }),
    width: 4032,
    height: 3024,
    lngLat: [139.76, 35.68],
    takenAt: 1_700_000_000_000,
    name: `${id}.jpg`,
  };
}

/** A two-stop film that shows photos p1 and p2 (p1 twice), uses p3 as its logo and a1 as its music. */
function sampleBackup(): FilmBackup {
  const film: Film = {
    ...newFilm('도쿄 여행'),
    stops: [
      { id: 'stop-1', name: '서울', lngLat: [126.98, 37.57], photoIds: ['p1'], pause: null, zoom: null },
      { id: 'stop-2', name: '도쿄', lngLat: [139.76, 35.68], photoIds: ['p2', 'p1'], pause: 2, zoom: 11, caption: '도착' },
    ],
    legs: [
      { id: 'leg-1', from: 'stop-1', to: 'stop-2', mode: 'flight', vehicle: 'plane', geometry: [[126.98, 37.57], [133, 37], [139.76, 35.68]], status: 'ok', duration: null, zoom: null, camera: 'auto' },
    ],
  };
  film.settings = { ...film.settings, title: '봄', audioId: 'a1', logoId: 'p3' };
  const audio: AudioRecord = { id: 'a1', blob: new Blob([new Uint8Array([9, 8, 7, 6, 5])], { type: 'audio/mpeg' }), name: '노래.mp3', duration: 183.4 };
  return { film, photos: [photo('p1', [1, 2, 3], [4]), photo('p2', [], [5, 6]), photo('p3', [7, 7, 7, 7], [8])], audio };
}

/** A container with the right magic bytes around an arbitrary manifest. */
function containerAround(manifest: unknown, media: number[] = []): Blob {
  const manifestBytes = new TextEncoder().encode(JSON.stringify(manifest));
  const length = new Uint8Array(4);
  new DataView(length.buffer).setUint32(0, manifestBytes.byteLength, true);
  return new Blob(['MAPREEL\n', length, manifestBytes, new Uint8Array(media)]);
}

describe('backup file', () => {
  it('brings back the film, every photo and the audio byte for byte', async () => {
    const original = sampleBackup();
    const file = await compressBackup(encodeBackup(original));
    const restored = await decodeBackup(await decompressBackup(file));

    expect(restored.film).toEqual(original.film);
    expect(restored.photos.map(({ blob, thumb, ...rest }) => ({ ...rest, blobType: blob.type, thumbType: thumb.type }))).toEqual(
      original.photos.map(({ blob, thumb, ...rest }) => ({ ...rest, blobType: blob.type, thumbType: thumb.type })),
    );
    for (let index = 0; index < original.photos.length; index++) {
      expect(await bytesOf(restored.photos[index].blob)).toEqual(await bytesOf(original.photos[index].blob));
      expect(await bytesOf(restored.photos[index].thumb)).toEqual(await bytesOf(original.photos[index].thumb));
    }
    expect(restored.audio).toMatchObject({ id: 'a1', name: '노래.mp3', duration: 183.4 });
    expect(restored.audio?.blob.type).toBe('audio/mpeg');
    expect(await bytesOf((restored.audio as AudioRecord).blob)).toEqual([9, 8, 7, 6, 5]);
  });

  it('keeps a film without photos or music', async () => {
    const backup: FilmBackup = { film: newFilm('빈 영상'), photos: [], audio: null };
    expect(await decodeBackup(await decompressBackup(await compressBackup(encodeBackup(backup))))).toEqual(backup);
  });

  it('refuses files that are not Mapreel backups', async () => {
    await expect(decompressBackup(new Blob(['<gpx></gpx>']))).rejects.toBeInstanceOf(BackupFileError);
    await expect(decodeBackup(new Blob(['PK\u0003\u0004 some other archive format']))).rejects.toMatchObject({ messages: backupFileErrors.notABackup });
    await expect(decodeBackup(new Blob(['MAP']))).rejects.toMatchObject({ messages: backupFileErrors.notABackup });
  });

  it('reports a file that was cut short or altered as damaged', async () => {
    const container = encodeBackup(sampleBackup());
    await expect(decodeBackup(container.slice(0, container.size - 2))).rejects.toMatchObject({ messages: backupFileErrors.damaged });
    await expect(decodeBackup(container.slice(0, 40))).rejects.toMatchObject({ messages: backupFileErrors.damaged });
    await expect(decodeBackup(containerAround({ version: 1, film: { id: 'x' }, photos: [], audio: null }))).rejects.toMatchObject({ messages: backupFileErrors.damaged });
    const stopWithoutPosition = { ...newFilm(), stops: [{ id: 's', name: '어딘가', photoIds: [] }] };
    await expect(decodeBackup(containerAround({ version: 1, film: stopWithoutPosition, photos: [], audio: null }))).rejects.toMatchObject({ messages: backupFileErrors.damaged });
  });

  it('says so when the file comes from a newer version', async () => {
    await expect(decodeBackup(containerAround({ version: 2, somethingNew: true }))).rejects.toMatchObject({ messages: backupFileErrors.tooNew });
  });
});

describe('withFreshIds', () => {
  it('gives the film, its photos and its audio new ids and keeps every reference pointing at the same media', () => {
    const original = sampleBackup();
    const { film, photos, audio } = withFreshIds(original, 1_800_000_000_000);
    const freshIdOf = (originalId: string): string => photos[original.photos.findIndex((candidate) => candidate.id === originalId)].id;

    expect(film.id).not.toBe(original.film.id);
    expect(new Set([...photos.map((candidate) => candidate.id), 'p1', 'p2', 'p3']).size).toBe(6);
    expect(photos.map((candidate) => candidate.name)).toEqual(['p1.jpg', 'p2.jpg', 'p3.jpg']);
    expect(photos.map((candidate) => candidate.blob)).toEqual(original.photos.map((candidate) => candidate.blob));
    expect(film.stops.map((stop) => stop.photoIds)).toEqual([[freshIdOf('p1')], [freshIdOf('p2'), freshIdOf('p1')]]);
    expect(film.settings.logoId).toBe(freshIdOf('p3'));
    expect(audio?.id).not.toBe('a1');
    expect(film.settings.audioId).toBe(audio?.id);
    expect(audio?.blob).toBe(original.audio?.blob);
    expect(film).toMatchObject({ name: '도쿄 여행', createdAt: original.film.createdAt, updatedAt: 1_800_000_000_000, legs: original.film.legs });
    expect(original.film.stops[0].photoIds).toEqual(['p1']);
  });

  it('starts the restored film unpinned and out of the archive', () => {
    const backup = sampleBackup();
    backup.film.pinned = true;
    backup.film.archived = true;
    expect(withFreshIds(backup).film).toMatchObject({ pinned: false, archived: false });
  });

  it('drops references to media the file lacks and media the film does not use', () => {
    const backup = sampleBackup();
    backup.photos = [backup.photos[0], photo('stray', [1], [1])];
    backup.audio = { ...(backup.audio as AudioRecord), id: 'another-track' };
    const { film, photos, audio } = withFreshIds(backup);

    expect(photos.map((candidate) => candidate.name)).toEqual(['p1.jpg']);
    expect(film.stops.map((stop) => stop.photoIds)).toEqual([[photos[0].id], [photos[0].id]]);
    expect(film.settings.logoId).toBeNull();
    expect(audio).toBeNull();
    expect(film.settings.audioId).toBeNull();
  });

  it('fills in settings an older file does not have', () => {
    const backup = sampleBackup();
    const { cardDesign: _cardDesign, statsCorner: _statsCorner, ...olderSettings } = backup.film.settings;
    backup.film.settings = olderSettings as Film['settings'];
    expect(withFreshIds(backup).film.settings).toMatchObject({ cardDesign: 'minimal', statsCorner: 'bottom-right', title: '봄' });
  });
});
