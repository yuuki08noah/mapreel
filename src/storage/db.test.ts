import { beforeEach, describe, expect, it, vi } from 'vitest';
import { newFilm } from '../core/defaults';
import type { AudioRecord, Film, PhotoRecord } from '../core/types';
import { deleteFilm, getAudio, getFilm, getPhoto, isAudioUsedByOtherFilm, saveAudio, saveFilm, savePhotos } from './db';

type FakeStore = Map<string, unknown>;

const databases = vi.hoisted(() => ({
  stores: new Map<string, Map<string, unknown>>(),
  /** Database names whose deletes fail, as IndexedDB does when a transaction aborts. */
  failingDeletes: new Set<string>(),
  nameOf: new Map<object, string>(),
}));

vi.mock('idb-keyval', () => {
  const guardDelete = (store: FakeStore): void => {
    if (databases.failingDeletes.has(databases.nameOf.get(store) as string)) throw new DOMException('The transaction was aborted', 'AbortError');
  };
  return {
    createStore: (databaseName: string): FakeStore => {
      const store: FakeStore = new Map();
      databases.stores.set(databaseName, store);
      databases.nameOf.set(store, databaseName);
      return store;
    },
    get: async (key: string, store: FakeStore) => store.get(key),
    set: async (key: string, value: unknown, store: FakeStore) => {
      store.set(key, value);
    },
    setMany: async (entries: [string, unknown][], store: FakeStore) => {
      for (const [key, value] of entries) store.set(key, value);
    },
    del: async (key: string, store: FakeStore) => {
      guardDelete(store);
      store.delete(key);
    },
    delMany: async (keys: string[], store: FakeStore) => {
      guardDelete(store);
      for (const key of keys) store.delete(key);
    },
    values: async (store: FakeStore) => [...store.values()],
  };
});

const photo = (id: string): PhotoRecord => ({ id, blob: new Blob([id]), thumb: new Blob([id]), width: 1, height: 1, name: `${id}.jpg` });
const track = (id: string): AudioRecord => ({ id, blob: new Blob([id]), name: `${id}.mp3`, duration: 1 });

function film(name: string, photoIds: string[], media: { logoId?: string; audioId?: string } = {}): Film {
  const created = newFilm(name);
  created.stops = [{ id: `${name}-stop`, name, lngLat: [0, 0], photoIds, pause: null, zoom: null }];
  created.settings = { ...created.settings, logoId: media.logoId ?? null, audioId: media.audioId ?? null };
  return created;
}

beforeEach(() => {
  for (const store of databases.stores.values()) store.clear();
  databases.failingDeletes.clear();
});

describe('deleteFilm', () => {
  it('removes the film together with its photos, logo and audio', async () => {
    const trip = film('trip', ['p1', 'p2'], { logoId: 'logo', audioId: 'song' });
    await saveFilm(trip);
    await savePhotos([photo('p1'), photo('p2'), photo('logo')]);
    await saveAudio(track('song'));

    await deleteFilm(trip.id);

    expect(await getFilm(trip.id)).toBeUndefined();
    expect(await Promise.all(['p1', 'p2', 'logo'].map(getPhoto))).toEqual([undefined, undefined, undefined]);
    expect(await getAudio('song')).toBeUndefined();
  });

  it('keeps media that another film still shows', async () => {
    const trip = film('trip', ['shared', 'own'], { logoId: 'logo', audioId: 'song' });
    const other = film('other', ['shared'], { logoId: 'logo', audioId: 'song' });
    await Promise.all([saveFilm(trip), saveFilm(other)]);
    await savePhotos([photo('shared'), photo('own'), photo('logo')]);
    await saveAudio(track('song'));

    await deleteFilm(trip.id);

    expect(await getPhoto('own')).toBeUndefined();
    expect(await getPhoto('shared')).toBeDefined();
    expect(await getPhoto('logo')).toBeDefined();
    expect(await getAudio('song')).toBeDefined();
  });

  it('leaves the photos and audio in place when the film itself could not be deleted', async () => {
    const trip = film('trip', ['p1'], { audioId: 'song' });
    await saveFilm(trip);
    await savePhotos([photo('p1')]);
    await saveAudio(track('song'));
    databases.failingDeletes.add('mapreel-films');

    await expect(deleteFilm(trip.id)).rejects.toThrow('aborted');

    expect(await getFilm(trip.id)).toBeDefined();
    expect(await getPhoto('p1')).toBeDefined();
    expect(await getAudio('song')).toBeDefined();
  });
});

describe('isAudioUsedByOtherFilm', () => {
  it('ignores the asking film and finds any other film with the track', async () => {
    const trip = film('trip', [], { audioId: 'song' });
    await saveFilm(trip);
    expect(await isAudioUsedByOtherFilm('song', trip.id)).toBe(false);

    await saveFilm(film('other', [], { audioId: 'song' }));
    expect(await isAudioUsedByOtherFilm('song', trip.id)).toBe(true);
    expect(await isAudioUsedByOtherFilm('another song', trip.id)).toBe(false);
  });
});
