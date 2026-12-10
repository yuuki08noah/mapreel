import type { AudioRecord } from '../core/types';
import { AUDIO_CHANNELS, AUDIO_SAMPLE_RATE } from './exportPlan';

const FADE_OUT_SECONDS = 1.5;

/** Renders exactly `duration` seconds of 48 kHz stereo from the track: looped when shorter, volume applied, faded out at the end. */
export async function renderSoundtrack(record: AudioRecord, duration: number, volume: number): Promise<AudioBuffer> {
  const context = new OfflineAudioContext({
    numberOfChannels: AUDIO_CHANNELS,
    length: Math.max(1, Math.round(duration * AUDIO_SAMPLE_RATE)),
    sampleRate: AUDIO_SAMPLE_RATE,
  });
  const decoded = await context.decodeAudioData(await record.blob.arrayBuffer());
  const source = context.createBufferSource();
  source.buffer = decoded;
  source.loop = decoded.duration < duration;
  const gain = context.createGain();
  gain.gain.setValueAtTime(volume, 0);
  gain.gain.setValueAtTime(volume, Math.max(0, duration - FADE_OUT_SECONDS));
  gain.gain.linearRampToValueAtTime(0, duration);
  source.connect(gain).connect(context.destination);
  source.start(0);
  return context.startRendering();
}
