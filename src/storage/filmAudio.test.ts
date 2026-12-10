import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AudioRecord } from '../core/types';
import { createFilmAudioKeeper, storeAudioWhileWanted } from './filmAudio';

const stored = vi.hoisted(() => ({
  audio: new Map<string, unknown>(),
  usedByOtherFilms: new Set<string>(),
  afterSave: null as (() => void) | null,
}));

vi.mock('./db', () => ({
  getAudio: async (id: string) => stored.audio.get(id),
  saveAudio: async (record: { id: string }) => {
    stored.audio.set(record.id, record);
    stored.afterSave?.();
  },
  deleteAudio: async (id: string) => {
    stored.audio.delete(id);
  },
  isAudioUsedByOtherFilm: async (audioId: string) => stored.usedByOtherFilms.has(audioId),
}));

const track = (id: string): AudioRecord => ({ id, blob: new Blob([id]), name: `${id}.mp3`, duration: 60 });
const alreadySaved = () => Promise.resolve(true);

beforeEach(() => {
  stored.audio.clear();
  stored.usedByOtherFilms.clear();
  stored.afterSave = null;
});

describe('createFilmAudioKeeper', () => {
  it('deletes a track once the open film stops using it', async () => {
    stored.audio.set('a1', track('a1'));
    const keeper = createFilmAudioKeeper(alreadySaved);
    keeper.observe('film', 'a1');
    keeper.observe('film', null);
    await keeper.settled();
    expect([...stored.audio.keys()]).toEqual([]);
  });

  it('puts the track back when undo restores it', async () => {
    const original = track('a1');
    stored.audio.set('a1', original);
    const keeper = createFilmAudioKeeper(alreadySaved);
    keeper.observe('film', 'a1');
    keeper.observe('film', null);
    await keeper.settled();
    keeper.observe('film', 'a1');
    await keeper.settled();
    expect(stored.audio.get('a1')).toBe(original);
  });

  it('follows a replacement through undo and redo, storing only the track in use', async () => {
    stored.audio.set('a1', track('a1'));
    const keeper = createFilmAudioKeeper(alreadySaved);
    keeper.observe('film', 'a1');

    stored.audio.set('a2', track('a2'));
    keeper.observe('film', 'a2');
    await keeper.settled();
    expect([...stored.audio.keys()]).toEqual(['a2']);

    keeper.observe('film', 'a1');
    await keeper.settled();
    expect([...stored.audio.keys()]).toEqual(['a1']);

    keeper.observe('film', 'a2');
    await keeper.settled();
    expect([...stored.audio.keys()]).toEqual(['a2']);
  });

  it('keeps a track that another film still uses', async () => {
    stored.audio.set('a1', track('a1'));
    stored.usedByOtherFilms.add('a1');
    const keeper = createFilmAudioKeeper(alreadySaved);
    keeper.observe('film', 'a1');
    keeper.observe('film', null);
    await keeper.settled();
    expect(stored.audio.has('a1')).toBe(true);
  });

  it('deletes nothing until the film that dropped the track is saved', async () => {
    stored.audio.set('a1', track('a1'));
    let markSaved = () => {};
    const saved = new Promise<boolean>((resolve) => {
      markSaved = () => resolve(true);
    });
    let reachedSave = () => {};
    const waitingForSave = new Promise<void>((resolve) => {
      reachedSave = resolve;
    });
    const keeper = createFilmAudioKeeper(() => {
      reachedSave();
      return saved;
    });
    keeper.observe('film', 'a1');
    keeper.observe('film', null);
    await waitingForSave;
    expect(stored.audio.has('a1')).toBe(true);

    markSaved();
    await keeper.settled();
    expect(stored.audio.has('a1')).toBe(false);
  });

  it('leaves a track alone when undo brings it back before the film was saved', async () => {
    stored.audio.set('a1', track('a1'));
    let markSaved = () => {};
    const saved = new Promise<boolean>((resolve) => {
      markSaved = () => resolve(true);
    });
    const keeper = createFilmAudioKeeper(() => saved);
    keeper.observe('film', 'a1');
    keeper.observe('film', null);
    keeper.observe('film', 'a1');
    markSaved();
    await keeper.settled();
    expect(stored.audio.has('a1')).toBe(true);
  });

  it('keeps the track when the film that dropped it could not be saved', async () => {
    const original = track('a1');
    stored.audio.set('a1', original);
    const keeper = createFilmAudioKeeper(() => Promise.resolve(false));
    keeper.observe('film', 'a1');
    keeper.observe('film', null);
    await keeper.settled();
    expect(stored.audio.get('a1')).toBe(original);

    keeper.observe('film', 'a1');
    await keeper.settled();
    expect(stored.audio.get('a1')).toBe(original);
  });

  it('touches no track when another film is opened or the film is closed', async () => {
    stored.audio.set('a1', track('a1'));
    stored.audio.set('a2', track('a2'));
    const keeper = createFilmAudioKeeper(alreadySaved);
    keeper.observe('first film', 'a1');
    keeper.observe('second film', 'a2');
    keeper.observe(null, null);
    keeper.observe('first film', 'a1');
    await keeper.settled();
    expect([...stored.audio.keys()]).toEqual(['a1', 'a2']);
  });

  it('does not restore a track into a different film that reuses its id', async () => {
    stored.audio.set('a1', track('a1'));
    const keeper = createFilmAudioKeeper(alreadySaved);
    keeper.observe('first film', 'a1');
    keeper.observe('first film', null);
    await keeper.settled();
    keeper.observe('second film', null);
    keeper.observe('second film', 'a1');
    await keeper.settled();
    expect(stored.audio.has('a1')).toBe(false);
  });
});

describe('storeAudioWhileWanted', () => {
  it('stores the track for a film that is still open', async () => {
    expect(await storeAudioWhileWanted(track('a1'), () => true)).toBe(true);
    expect(stored.audio.has('a1')).toBe(true);
  });

  it('stores nothing when the film was closed while the file was being read', async () => {
    expect(await storeAudioWhileWanted(track('a1'), () => false)).toBe(false);
    expect(stored.audio.size).toBe(0);
  });

  it('takes the track back out when the film is closed while it is being written', async () => {
    let filmOpen = true;
    stored.afterSave = () => {
      filmOpen = false;
    };
    expect(await storeAudioWhileWanted(track('a1'), () => filmOpen)).toBe(false);
    expect(stored.audio.size).toBe(0);
  });
});
