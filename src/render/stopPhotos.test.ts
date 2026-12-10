import { describe, expect, it, vi, type Mock } from 'vitest';
import type { Stop } from '../core/types';
import { StopPhotos, type PhotoDecoder } from './stopPhotos';

interface FakeBitmap {
  label: string;
  close: Mock;
}

function bitmap(label: string): ImageBitmap & FakeBitmap {
  return { label, close: vi.fn() } as unknown as ImageBitmap & FakeBitmap;
}

function stopWith(photoIds: string[]): Stop {
  return { id: 'stop', name: '서울', lngLat: [127, 37.5], photoIds, pause: null, zoom: null };
}

/** Decodes instantly and keeps every export-sized bitmap it handed out, so tests can count the ones still open. */
function instantDecoder(undecodable: string[] = []) {
  const sharpBitmaps: (ImageBitmap & FakeBitmap)[] = [];
  const decoder: PhotoDecoder = {
    thumbnail: vi.fn(async (id: string) => (undecodable.includes(id) ? null : bitmap(`thumb:${id}`))),
    sharp: vi.fn(async (id: string) => {
      const sharp = bitmap(`sharp:${id}`);
      sharpBitmaps.push(sharp);
      return sharp;
    }),
  };
  const openSharpCount = () => sharpBitmaps.filter((sharp) => sharp.close.mock.calls.length === 0).length;
  return { decoder, sharpBitmaps, openSharpCount };
}

const labelOf = (photos: StopPhotos, id: string) => (photos.bitmaps.get(id) as (ImageBitmap & FakeBitmap) | undefined)?.label;

describe('StopPhotos', () => {
  it('keeps at most two export-sized bitmaps alive through a stop with many photos', async () => {
    const { decoder, openSharpCount } = instantDecoder();
    const photos = new StopPhotos(decoder);
    const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
    await photos.show(stopWith(ids), 6);
    expect([...photos.bitmaps.keys()]).toEqual(ids);

    let mostOpen = 0;
    for (let turn = 0; turn < ids.length; turn++) {
      await photos.focus(turn + 0.5);
      // Let the look-ahead decode land too before counting.
      await Promise.resolve();
      mostOpen = Math.max(mostOpen, openSharpCount());
      expect(labelOf(photos, ids[turn])).toBe(`sharp:${ids[turn]}`);
      if (turn > 0) expect(labelOf(photos, ids[turn - 1])).toBe(`thumb:${ids[turn - 1]}`);
    }
    expect(mostOpen).toBe(2);

    photos.clear();
    expect(openSharpCount()).toBe(0);
    expect(photos.bitmaps.size).toBe(0);
  });

  it('asks for nothing new while the same photo stays on screen', async () => {
    const { decoder } = instantDecoder();
    const photos = new StopPhotos(decoder);
    await photos.show(stopWith(['a', 'b']), 4);
    await photos.focus(0.1);
    expect(photos.focus(0.2)).toBeNull();
    expect(photos.focus(1.9)).toBeNull();
    expect(decoder.sharp).toHaveBeenCalledTimes(2);
  });

  it('loads only the photos that get a turn in a short hold', async () => {
    const { decoder } = instantDecoder();
    const photos = new StopPhotos(decoder);
    await photos.show(stopWith(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']), 1);
    expect([...photos.bitmaps.keys()]).toEqual(['a', 'b']);
    expect(decoder.thumbnail).toHaveBeenCalledTimes(2);
  });

  it('gives the turn of a photo that cannot be decoded to the next one', async () => {
    const { decoder } = instantDecoder(['b']);
    const photos = new StopPhotos(decoder);
    await photos.show(stopWith(['a', 'b', 'c']), 1);
    expect([...photos.bitmaps.keys()]).toEqual(['a', 'c']);
  });

  it('closes a decode that finishes after the export was cancelled', async () => {
    let finishDecode!: (sharp: ImageBitmap) => void;
    const decoder: PhotoDecoder = {
      thumbnail: async (id) => bitmap(`thumb:${id}`),
      sharp: () => new Promise<ImageBitmap>((resolve) => {
        finishDecode = resolve;
      }),
    };
    const photos = new StopPhotos(decoder);
    await photos.show(stopWith(['a']), 2);
    const pending = photos.focus(0);
    photos.clear();

    const late = bitmap('sharp:a');
    finishDecode(late);
    await pending;
    expect(late.close).toHaveBeenCalledTimes(1);
    expect(photos.bitmaps.size).toBe(0);
  });

  it('keeps the thumbnail when no sharper decode is needed or it fails', async () => {
    const decoder: PhotoDecoder = {
      thumbnail: async (id) => bitmap(`thumb:${id}`),
      sharp: vi.fn(async (id: string) => {
        if (id === 'b') throw new Error('corrupt original');
        return null;
      }),
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const photos = new StopPhotos(decoder);
    await photos.show(stopWith(['a', 'b']), 2);
    await photos.focus(0);
    await photos.focus(1.5);
    expect(labelOf(photos, 'a')).toBe('thumb:a');
    expect(labelOf(photos, 'b')).toBe('thumb:b');
    warn.mockRestore();
  });

  it('keeps a pinned bitmap through stop changes without ever closing it', async () => {
    const { decoder } = instantDecoder();
    const photos = new StopPhotos(decoder);
    const logo = bitmap('logo');
    photos.pin('logo', logo);
    await photos.show(stopWith(['a']), 2);
    await photos.show(stopWith(['b']), 2);
    await photos.show(undefined, 0);
    expect(labelOf(photos, 'logo')).toBe('logo');
    photos.clear();
    expect(photos.bitmaps.size).toBe(0);
    expect(logo.close).not.toHaveBeenCalled();
  });
});
