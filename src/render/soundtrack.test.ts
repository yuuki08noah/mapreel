import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../core/defaults';
import type { AudioRecord, FilmSettings } from '../core/types';
import type { ExportWarning } from './exporter';
import { prepareSoundtrack, type SoundtrackSource } from './soundtrack';

const RECORD = { id: 'song', name: 'song.mp3', duration: 12 } as AudioRecord;
const BUFFER = { duration: 30 } as AudioBuffer;
const WITH_MUSIC: FilmSettings = { ...DEFAULT_SETTINGS, audioId: 'song', audioVolume: 0.6 };

function source(overrides: Partial<SoundtrackSource> = {}): SoundtrackSource {
  return {
    record: async () => RECORD,
    codec: async () => 'aac',
    render: async () => BUFFER,
    ...overrides,
  };
}

async function prepare(settings: FilmSettings, from: SoundtrackSource) {
  const warnings: ExportWarning[] = [];
  const soundtrack = await prepareSoundtrack(settings, 30, from, (warning) => warnings.push(warning));
  return { soundtrack, codes: warnings.map((warning) => warning.code) };
}

describe('prepareSoundtrack', () => {
  it('mixes the track at the film volume without any warning', async () => {
    const render = vi.fn(async () => BUFFER);
    const { soundtrack, codes } = await prepare(WITH_MUSIC, source({ render }));
    expect(soundtrack).toEqual({ codec: 'aac', buffer: BUFFER });
    expect(render).toHaveBeenCalledWith(RECORD, 30, 0.6);
    expect(codes).toEqual([]);
  });

  it('stays silent, and says nothing, for a film without music or with the volume at zero', async () => {
    const record = vi.fn(async () => RECORD);
    expect(await prepare({ ...WITH_MUSIC, audioId: null }, source({ record }))).toEqual({ soundtrack: null, codes: [] });
    expect(await prepare({ ...WITH_MUSIC, audioVolume: 0 }, source({ record }))).toEqual({ soundtrack: null, codes: [] });
    expect(record).not.toHaveBeenCalled();
  });

  it('warns instead of silently dropping music whose file is gone', async () => {
    const quiet = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(await prepare(WITH_MUSIC, source({ record: async () => undefined }))).toEqual({ soundtrack: null, codes: ['audio-missing'] });
    const unreadable = source({ record: () => Promise.reject(new Error('database closed')) });
    expect(await prepare(WITH_MUSIC, unreadable)).toEqual({ soundtrack: null, codes: ['audio-missing'] });
    quiet.mockRestore();
  });

  it('warns when the browser has no audio encoder for MP4', async () => {
    const render = vi.fn(async () => BUFFER);
    expect(await prepare(WITH_MUSIC, source({ codec: async () => null, render }))).toEqual({ soundtrack: null, codes: ['audio-unsupported'] });
    expect(render).not.toHaveBeenCalled();
  });

  it('warns when the file cannot be decoded', async () => {
    const quiet = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const broken = source({ render: () => Promise.reject(new Error('EncodingError')) });
    expect(await prepare(WITH_MUSIC, broken)).toEqual({ soundtrack: null, codes: ['audio-undecodable'] });
    quiet.mockRestore();
  });
});
