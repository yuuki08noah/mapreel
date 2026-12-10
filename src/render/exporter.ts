// OWNER: render agent. Frame-exact offline render to MP4 via WebCodecs + mediabunny.
import type { Film } from '../core/types';

export interface ExportProgress {
  phase: 'preparing' | 'rendering' | 'encoding' | 'finalizing' | 'done';
  frame: number;
  totalFrames: number;
  /** seconds remaining, estimated */
  eta: number | null;
}

export interface ExportOptions {
  film: Film;
  /** Host element the export map is mounted in (visible so the browser keeps rendering). */
  host: HTMLElement;
  onProgress: (p: ExportProgress) => void;
  signal: AbortSignal;
  /** Render only the first N seconds (quick preview). */
  limitSeconds?: number;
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

export function estimateExport(_film: Film): ExportEstimate {
  throw new Error('not implemented');
}

/** True when this browser can encode H.264 via WebCodecs at the film's size. */
export async function canExport(_film: Film): Promise<{ ok: boolean; reason?: string }> {
  throw new Error('not implemented');
}

export async function exportVideo(_opts: ExportOptions): Promise<Blob> {
  throw new Error('not implemented');
}
