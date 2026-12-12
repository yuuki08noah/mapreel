import type { AudioCodec } from 'mediabunny';
import type { AudioRecord, FilmSettings } from '../core/types';
import type { ExportWarning } from './exporter';

export interface Soundtrack {
  buffer: AudioBuffer;
  codec: AudioCodec;
}

/** Where the film's music comes from and how it is rendered; a seam so the decision logic runs without Web Audio. */
export interface SoundtrackSource {
  record(id: string): Promise<AudioRecord | undefined>;
  codec(): Promise<AudioCodec | null>;
  render(record: AudioRecord, duration: number, volume: number): Promise<AudioBuffer>;
}

const WARNINGS = {
  missing: {
    code: 'audio-missing',
    message: {
      en: 'Couldn’t find the music file. If you continue, the video will have no sound.',
      ko: '음악 파일을 찾을 수 없어요. 이대로 두면 소리 없는 영상이 만들어져요.',
    },
  },
  unsupported: {
    code: 'audio-unsupported',
    message: {
      en: 'This browser can’t add music to the video. If you continue, the video will have no sound.',
      ko: '이 브라우저는 영상에 음악을 넣을 수 없어요. 이대로 두면 소리 없는 영상이 만들어져요.',
    },
  },
  undecodable: {
    code: 'audio-undecodable',
    message: {
      en: 'Couldn’t read the music file. If you continue, the video will have no sound.',
      ko: '음악 파일을 읽을 수 없어요. 이대로 두면 소리 없는 영상이 만들어져요.',
    },
  },
} as const satisfies Record<string, ExportWarning>;

/**
 * The film's music mixed to the export's length, or null when the film has none. A film that asks for music but
 * cannot get it also resolves null, after telling `warn` why: the export goes on silent only with the user informed.
 */
export async function prepareSoundtrack(
  settings: FilmSettings,
  duration: number,
  source: SoundtrackSource,
  warn: (warning: ExportWarning) => void,
): Promise<Soundtrack | null> {
  if (!settings.audioId || settings.audioVolume <= 0) return null;
  let record: AudioRecord | undefined;
  try {
    record = await source.record(settings.audioId);
  } catch (error) {
    console.warn('The audio record could not be read.', error);
  }
  if (!record) {
    warn(WARNINGS.missing);
    return null;
  }
  const codec = await source.codec();
  if (!codec) {
    warn(WARNINGS.unsupported);
    return null;
  }
  try {
    return { codec, buffer: await source.render(record, duration, settings.audioVolume) };
  } catch (error) {
    console.warn('The soundtrack could not be decoded.', error);
    warn(WARNINGS.undecodable);
    return null;
  }
}
