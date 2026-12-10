import { Mp4OutputFormat, Quality, canEncodeVideo, getFirstEncodableAudioCodec, type AudioCodec, type VideoCodec } from 'mediabunny';
import { AUDIO_BITRATE, AUDIO_CHANNELS, AUDIO_SAMPLE_RATE, AVC_PROFILES, avcCodecString, avcLevelIdc, videoBitrate } from './exportPlan';

export interface VideoEncoding {
  codec: VideoCodec;
  /** Set for H.264: mediabunny's automatic level ignores frame rate, which under-declares 60 fps streams. */
  fullCodecString?: string;
  bitrate: number;
}

/** First encoder this browser supports for the frame size that MP4 can carry: H.264, then HEVC, then VP9. */
export async function pickVideoEncoding(width: number, height: number, fps: number): Promise<VideoEncoding | null> {
  const bitrate = videoBitrate(width, height, fps);
  const quality = new Quality({ bitrate });
  const levelIdc = avcLevelIdc(width, height, fps, bitrate);
  // WebKit's H.264 encoder stalls on High profile (mediabunny works around the same bug), so Safari only gets Constrained Baseline.
  const profiles = /apple/i.test(navigator.vendor) ? AVC_PROFILES.slice(-1) : AVC_PROFILES;
  for (const profile of profiles) {
    const fullCodecString = avcCodecString(profile, levelIdc);
    if (await canEncodeVideo('avc', { width, height, quality, frameRate: fps, fullCodecString })) return { codec: 'avc', fullCodecString, bitrate };
  }
  const muxable = new Mp4OutputFormat().getSupportedVideoCodecs();
  for (const codec of ['hevc', 'vp9'] as const) {
    if (muxable.includes(codec) && await canEncodeVideo(codec, { width, height, quality, frameRate: fps })) return { codec, bitrate };
  }
  return null;
}

/** AAC when the browser can encode it, otherwise Opus (which MP4 also carries); null when neither works. */
export function pickAudioCodec(): Promise<AudioCodec | null> {
  const muxable = new Mp4OutputFormat().getSupportedAudioCodecs();
  const candidates = (['aac', 'opus'] as const).filter((codec) => muxable.includes(codec));
  return getFirstEncodableAudioCodec(candidates, { numberOfChannels: AUDIO_CHANNELS, sampleRate: AUDIO_SAMPLE_RATE, quality: new Quality({ bitrate: AUDIO_BITRATE }) });
}
