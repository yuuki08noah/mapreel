// OWNER: render agent. Frame-exact offline render to MP4 via WebCodecs + mediabunny.
import { RESOLUTION_SIZE, canonicalViewport } from '../core/defaults';
import { buildTimeline } from '../core/timeline';
import type { Film } from '../core/types';
import type { Language } from '../i18n';
import { AUDIO_BITRATE, videoBitrate, type ExportStoragePlan } from './exportPlan';
import { storagePlanFor } from './exportStorage';

export type { ExportStoragePlan } from './exportPlan';
export { pickExportFile } from './exportStorage';

export interface ExportProgress {
  phase: 'preparing' | 'rendering' | 'encoding' | 'finalizing' | 'done';
  frame: number;
  totalFrames: number;
  /** seconds remaining, estimated */
  eta: number | null;
}

/** Something that did not stop the export but changes what the user gets. */
export interface ExportWarning {
  code: 'audio-missing' | 'audio-unsupported' | 'audio-undecodable' | 'logo-missing';
  /** Ready to show, in both languages so it follows a language switch. */
  message: Record<Language, string>;
}

export interface ExportOptions {
  film: Film;
  /** Host element the export map is mounted in (visible so the browser keeps rendering). */
  host: HTMLElement;
  onProgress: (p: ExportProgress) => void;
  signal: AbortSignal;
  /** Render only the first N seconds (quick preview). */
  limitSeconds?: number;
  /**
   * Called while the export prepares, before the first frame, for every problem that changes the result
   * (music or logo left out). Without it warnings only reach the console.
   */
  onWarning?: (warning: ExportWarning) => void;
  /**
   * Stream the MP4 straight into this file (from `pickExportFile`) instead of assembling it in memory.
   * The resolved Blob is then the saved file itself: there is nothing left to download.
   */
  file?: FileSystemFileHandle;
}

export interface ExportEstimate {
  width: number;
  height: number;
  fps: number;
  duration: number;
  frames: number;
  /** rough output size in bytes */
  bytes: number;
}

export function estimateExport(film: Film): ExportEstimate {
  const { settings } = film;
  const { width, height } = RESOLUTION_SIZE(settings.resolution, settings.aspect);
  const fps = settings.fps;
  const duration = buildTimeline(film, canonicalViewport(settings.aspect)).duration;
  const bitsPerSecond = videoBitrate(width, height, fps) + (settings.audioId && settings.audioVolume > 0 ? AUDIO_BITRATE : 0);
  return { width, height, fps, duration, frames: Math.round(duration * fps), bytes: Math.round((bitsPerSecond * duration) / 8) };
}

/**
 * Where an export of this size can go in this browser. `mode: 'disk'` asks the caller to get a file from
 * `pickExportFile` inside the export click and pass it as `ExportOptions.file`; `allowed: false` means the film is
 * too large to assemble in memory here and `exportVideo` would refuse it.
 */
export function exportStorageMode(estimate: ExportEstimate): ExportStoragePlan {
  return storagePlanFor(estimate.bytes);
}

/** True when this browser can encode H.264 via WebCodecs at the film's size. */
export async function canExport(film: Film): Promise<{ ok: boolean; reason?: Record<Language, string> }> {
  if (typeof VideoEncoder === 'undefined') {
    return {
      ok: false,
      reason: {
        en: 'This browser can’t export video. Open Mapreel in the latest Chrome or Edge.',
        ko: '이 브라우저는 영상 내보내기를 지원하지 않습니다. 최신 Chrome 또는 Edge에서 열어 주세요.',
      },
    };
  }
  const { settings } = film;
  const { width, height } = RESOLUTION_SIZE(settings.resolution, settings.aspect);
  // Lazy on purpose: mediabunny stays out of the editor's startup bundle until export is actually considered.
  const { pickVideoEncoding } = await import('./encoding');
  if (await pickVideoEncoding(width, height, settings.fps)) return { ok: true };
  return {
    ok: false,
    reason: {
      en: `This device can’t encode ${width}×${height} video at ${settings.fps} fps. Lower the resolution or frame rate.`,
      ko: `이 기기에서는 ${width}×${height} ${settings.fps}fps 영상을 인코딩할 수 없습니다. 해상도나 프레임 수를 낮춰 주세요.`,
    },
  };
}

export async function exportVideo(opts: ExportOptions): Promise<Blob> {
  // Lazy on purpose: the render pipeline (mediabunny, Web Audio mixing) loads only when an export starts.
  const [{ renderFilm }, { MapScene }] = await Promise.all([import('./pipeline'), import('../map/scene')]);
  return renderFilm(opts, (sceneOptions) => MapScene.create(sceneOptions));
}
