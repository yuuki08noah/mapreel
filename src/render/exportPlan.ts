// Pure export arithmetic (no WebCodecs, no mediabunny) so the editor can estimate without loading the encoder.
import type { Language } from '../i18n';

export const AUDIO_SAMPLE_RATE = 48000;
export const AUDIO_CHANNELS = 2;
export const AUDIO_BITRATE = 192_000;
export const KEY_FRAME_INTERVAL_SECONDS = 2;

const MEBIBYTE = 1024 ** 2;
const GIBIBYTE = 1024 ** 3;
/** Share of device memory one in-memory export may take as output; chunks and the assembled file coexist, so RAM peaks near twice this. */
const MEMORY_EXPORT_SHARE = 0.1875;
/** `navigator.deviceMemory` stand-in for browsers that do not report it (Safari, Firefox). */
const UNREPORTED_DEVICE_MEMORY = 3;
/** Below this share of the limit an in-memory export needs no second thought. */
const COMFORTABLE_SHARE = 0.5;

/** Largest output, in bytes, the in-memory path attempts on a device with this much RAM (GiB, as `navigator.deviceMemory` reports it). */
export function memoryExportLimit(deviceMemoryGigabytes: number | undefined): number {
  const memory = Math.min(8, Math.max(1, deviceMemoryGigabytes ?? UNREPORTED_DEVICE_MEMORY));
  return Math.round(memory * MEMORY_EXPORT_SHARE * GIBIBYTE);
}

export interface ExportStoragePlan {
  /** `disk`: big enough that it should be streamed into a file the user picks first. `memory`: assembled in RAM, then downloaded. */
  mode: 'disk' | 'memory';
  /** False when the export is too large to attempt here. */
  allowed: boolean;
  /** Line to show with the estimate, in both languages so it follows a language switch; null when there is nothing to say. */
  warning: Record<Language, string> | null;
}

function formatSize(bytes: number): string {
  return bytes >= GIBIBYTE ? `${(bytes / GIBIBYTE).toFixed(1)}GB` : `${Math.round(bytes / MEBIBYTE)}MB`;
}

/** Decides where an export of `estimatedBytes` can be written before a single frame is rendered. */
export function planExportStorage(estimatedBytes: number, canStreamToDisk: boolean, deviceMemoryGigabytes: number | undefined): ExportStoragePlan {
  const limit = memoryExportLimit(deviceMemoryGigabytes);
  if (estimatedBytes <= limit * COMFORTABLE_SHARE) return { mode: 'memory', allowed: true, warning: null };
  if (canStreamToDisk) return { mode: 'disk', allowed: true, warning: null };
  if (estimatedBytes <= limit) {
    return {
      mode: 'memory',
      allowed: true,
      warning: {
        en: 'This video is large and may run out of memory. Close other tabs and apps before exporting.',
        ko: '영상이 커서 메모리가 모자랄 수 있어요. 다른 탭과 앱을 닫고 내보내 주세요.',
      },
    };
  }
  const size = formatSize(estimatedBytes);
  const maximum = formatSize(limit);
  return {
    mode: 'memory',
    allowed: false,
    warning: {
      en: `This video is too large (about ${size}). This browser can make videos up to ${maximum}. Lower the resolution or frame rate.`,
      ko: `영상이 너무 커요(약 ${size}). 이 브라우저에서는 ${maximum}까지 만들 수 있어요. 해상도나 프레임 수를 낮춰 주세요.`,
    },
  };
}

/** Target bits per second for a 16:9 frame of the given short side, at 30 and 60 fps. */
const BITRATE_BY_SHORT_SIDE: { shortSide: number; at30: number; at60: number }[] = [
  { shortSide: 720, at30: 6_000_000, at60: 9_000_000 },
  { shortSide: 1080, at30: 12_000_000, at60: 20_000_000 },
  { shortSide: 1440, at30: 24_000_000, at60: 36_000_000 },
  { shortSide: 2160, at30: 45_000_000, at60: 68_000_000 },
];

export function videoBitrate(width: number, height: number, fps: number): number {
  const shortSide = Math.min(width, height);
  const row = BITRATE_BY_SHORT_SIDE.find((candidate) => shortSide <= candidate.shortSide) ?? BITRATE_BY_SHORT_SIDE[BITRATE_BY_SHORT_SIDE.length - 1];
  const widescreenPixels = row.shortSide * ((row.shortSide * 16) / 9);
  // Square frames have fewer pixels than 16:9 at the same short side; bitrate need grows sub-linearly with pixel count.
  const pixelFactor = Math.pow((width * height) / widescreenPixels, 0.75);
  const bitrate = (fps > 30 ? row.at60 : row.at30) * pixelFactor;
  return Math.round(bitrate / 100_000) * 100_000;
}

/** H.264 Annex A limits: macroblocks per second, macroblocks per frame, bits per second. */
const AVC_LEVELS: { levelIdc: number; maxMacroblocksPerSecond: number; maxFrameMacroblocks: number; maxBitrate: number }[] = [
  { levelIdc: 0x1f, maxMacroblocksPerSecond: 108_000, maxFrameMacroblocks: 3_600, maxBitrate: 14_000_000 },
  { levelIdc: 0x20, maxMacroblocksPerSecond: 216_000, maxFrameMacroblocks: 5_120, maxBitrate: 20_000_000 },
  { levelIdc: 0x28, maxMacroblocksPerSecond: 245_760, maxFrameMacroblocks: 8_192, maxBitrate: 20_000_000 },
  { levelIdc: 0x29, maxMacroblocksPerSecond: 245_760, maxFrameMacroblocks: 8_192, maxBitrate: 50_000_000 },
  { levelIdc: 0x2a, maxMacroblocksPerSecond: 522_240, maxFrameMacroblocks: 8_704, maxBitrate: 50_000_000 },
  { levelIdc: 0x32, maxMacroblocksPerSecond: 589_824, maxFrameMacroblocks: 22_080, maxBitrate: 135_000_000 },
  { levelIdc: 0x33, maxMacroblocksPerSecond: 983_040, maxFrameMacroblocks: 36_864, maxBitrate: 240_000_000 },
  { levelIdc: 0x34, maxMacroblocksPerSecond: 2_073_600, maxFrameMacroblocks: 36_864, maxBitrate: 240_000_000 },
  { levelIdc: 0x3c, maxMacroblocksPerSecond: 4_177_920, maxFrameMacroblocks: 139_264, maxBitrate: 240_000_000 },
];

/** Lowest H.264 level whose frame size, decode rate and bitrate limits all admit the stream (0x33 = 5.1 for 4K30). */
export function avcLevelIdc(width: number, height: number, fps: number, bitrate: number): number {
  const frameMacroblocks = Math.ceil(width / 16) * Math.ceil(height / 16);
  const level = AVC_LEVELS.find((candidate) =>
    frameMacroblocks <= candidate.maxFrameMacroblocks
    && frameMacroblocks * fps <= candidate.maxMacroblocksPerSecond
    && bitrate <= candidate.maxBitrate) ?? AVC_LEVELS[AVC_LEVELS.length - 1];
  return level.levelIdc;
}

/** High, Main, then Constrained Baseline (profile_idc + constraint flags), most efficient first. */
export const AVC_PROFILES = ['6400', '4d00', '4240'] as const;

export function avcCodecString(profile: (typeof AVC_PROFILES)[number], levelIdc: number): string {
  return `avc1.${profile}${levelIdc.toString(16).padStart(2, '0')}`;
}
