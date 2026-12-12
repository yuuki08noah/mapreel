// The `.mapreel` file: a gzip stream around one container holding a film, its photos and its audio track.
// Container layout: 8 magic bytes, uint32 (little endian) manifest length, the manifest as UTF-8 JSON, then every
// media blob back to back in the order the manifest lists them.
import { normalizeFilm, uid } from '../core/defaults';
import type { AudioRecord, Film, PhotoRecord } from '../core/types';
import { LocalizedError } from '../i18n';
import { backupFileErrors } from './messages';

export interface FilmBackup {
  film: Film;
  photos: PhotoRecord[];
  audio: AudioRecord | null;
}

/** A backup file that cannot be used; its message is ready to show to the user. */
export class BackupFileError extends LocalizedError {}

const MAGIC = 'MAPREEL\n';
const FORMAT_VERSION = 1;
const PREAMBLE_BYTES = MAGIC.length + 4;

const { notABackup: NOT_A_BACKUP, damaged: DAMAGED, tooNew: TOO_NEW } = backupFileErrors;

interface BlobEntry {
  type: string;
  size: number;
}

type PhotoEntry = Omit<PhotoRecord, 'blob' | 'thumb'> & { blob: BlobEntry; thumb: BlobEntry };
type AudioEntry = Omit<AudioRecord, 'blob'> & { blob: BlobEntry };

interface Manifest {
  version: number;
  film: Film;
  photos: PhotoEntry[];
  audio: AudioEntry | null;
}

/** Builds the container without copying any media: the result references the given blobs. */
export function encodeBackup(backup: FilmBackup): Blob {
  const media: Blob[] = [];
  const entryFor = (blob: Blob): BlobEntry => {
    media.push(blob);
    return { type: blob.type, size: blob.size };
  };
  const manifest: Manifest = {
    version: FORMAT_VERSION,
    film: backup.film,
    photos: backup.photos.map(({ blob, thumb, ...rest }) => ({ ...rest, blob: entryFor(blob), thumb: entryFor(thumb) })),
    audio: backup.audio ? { id: backup.audio.id, name: backup.audio.name, duration: backup.audio.duration, blob: entryFor(backup.audio.blob) } : null,
  };
  const manifestBytes = new TextEncoder().encode(JSON.stringify(manifest));
  const preamble = new Uint8Array(PREAMBLE_BYTES);
  for (let index = 0; index < MAGIC.length; index++) preamble[index] = MAGIC.charCodeAt(index);
  new DataView(preamble.buffer).setUint32(MAGIC.length, manifestBytes.byteLength, true);
  return new Blob([preamble, manifestBytes, ...media], { type: 'application/octet-stream' });
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isBlobEntry = (value: unknown): value is BlobEntry =>
  isRecord(value) && typeof value.type === 'string' && Number.isSafeInteger(value.size) && (value.size as number) >= 0;
const isStringArray = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === 'string');
const isLngLat = (value: unknown): boolean => Array.isArray(value) && value.length === 2 && Number.isFinite(value[0]) && Number.isFinite(value[1]);

function isManifest(value: unknown): value is Manifest {
  if (!isRecord(value) || !isRecord(value.film) || !Array.isArray(value.photos)) return false;
  const film = value.film;
  if (typeof film.id !== 'string' || typeof film.name !== 'string' || !isRecord(film.settings) || !Array.isArray(film.stops) || !Array.isArray(film.legs)) return false;
  for (const stop of film.stops as unknown[]) {
    if (!isRecord(stop) || typeof stop.id !== 'string' || typeof stop.name !== 'string' || !isLngLat(stop.lngLat) || !isStringArray(stop.photoIds)) return false;
  }
  for (const leg of film.legs as unknown[]) {
    if (!isRecord(leg) || typeof leg.from !== 'string' || typeof leg.to !== 'string' || !Array.isArray(leg.geometry) || !leg.geometry.every(isLngLat)) return false;
  }
  for (const photo of value.photos as unknown[]) {
    if (!isRecord(photo) || typeof photo.id !== 'string' || !isBlobEntry(photo.blob) || !isBlobEntry(photo.thumb)) return false;
  }
  return value.audio === null || (isRecord(value.audio) && typeof value.audio.id === 'string' && isBlobEntry(value.audio.blob));
}

/** Reads a container back. Media comes out as slices of `container`, so nothing is copied here either. */
export async function decodeBackup(container: Blob): Promise<FilmBackup> {
  if (container.size < PREAMBLE_BYTES) throw new BackupFileError(NOT_A_BACKUP);
  const preamble = new Uint8Array(await container.slice(0, PREAMBLE_BYTES).arrayBuffer());
  for (let index = 0; index < MAGIC.length; index++) {
    if (preamble[index] !== MAGIC.charCodeAt(index)) throw new BackupFileError(NOT_A_BACKUP);
  }
  const mediaStart = PREAMBLE_BYTES + new DataView(preamble.buffer).getUint32(MAGIC.length, true);
  if (mediaStart > container.size) throw new BackupFileError(DAMAGED);

  let manifest: unknown;
  try {
    manifest = JSON.parse(await container.slice(PREAMBLE_BYTES, mediaStart).text());
  } catch {
    throw new BackupFileError(DAMAGED);
  }
  if (isRecord(manifest) && typeof manifest.version === 'number' && manifest.version > FORMAT_VERSION) throw new BackupFileError(TOO_NEW);
  if (!isManifest(manifest)) throw new BackupFileError(DAMAGED);

  let offset = mediaStart;
  const take = (entry: BlobEntry): Blob => {
    const end = offset + entry.size;
    if (end > container.size) throw new BackupFileError(DAMAGED);
    const blob = container.slice(offset, end, entry.type);
    offset = end;
    return blob;
  };
  const photos: PhotoRecord[] = [];
  for (const { blob, thumb, ...rest } of manifest.photos) photos.push({ ...rest, blob: take(blob), thumb: take(thumb) });
  const audio: AudioRecord | null = manifest.audio ? { id: manifest.audio.id, name: manifest.audio.name, duration: manifest.audio.duration, blob: take(manifest.audio.blob) } : null;
  return { film: manifest.film, photos, audio };
}

export function compressBackup(container: Blob): Promise<Blob> {
  return new Response(container.stream().pipeThrough(new CompressionStream('gzip'))).blob();
}

export async function decompressBackup(file: Blob): Promise<Blob> {
  try {
    return await new Response(file.stream().pipeThrough(new DecompressionStream('gzip'))).blob();
  } catch {
    throw new BackupFileError(NOT_A_BACKUP);
  }
}

/** The backup as a new film: fresh ids for the film, its photos and its audio, with every reference following.
 *  Photos the film does not show are left out; references to media the file lacks are dropped. */
export function withFreshIds(backup: FilmBackup, now: number = Date.now()): FilmBackup {
  const source = normalizeFilm(backup.film);
  const freshPhotoIds = new Map<string, string>();
  const photos: PhotoRecord[] = [];
  const adopt = (photoId: string): string | null => {
    let freshId = freshPhotoIds.get(photoId);
    if (freshId) return freshId;
    const photo = backup.photos.find((candidate) => candidate.id === photoId);
    if (!photo) return null;
    freshId = uid();
    freshPhotoIds.set(photoId, freshId);
    photos.push({ ...photo, id: freshId });
    return freshId;
  };

  const stops = source.stops.map((stop) => ({ ...stop, photoIds: stop.photoIds.flatMap((photoId) => adopt(photoId) ?? []) }));
  const logoId = source.settings.logoId ? adopt(source.settings.logoId) : null;
  const audio = backup.audio && backup.audio.id === source.settings.audioId ? { ...backup.audio, id: uid() } : null;
  const film: Film = {
    ...source,
    id: uid(),
    stops,
    settings: { ...source.settings, logoId, audioId: audio ? audio.id : null },
    updatedAt: now,
    pinned: false,
    archived: false,
  };
  return { film, photos, audio };
}
