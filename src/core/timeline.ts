// OWNER: timeline agent. Pure, deterministic, DOM-free. Same (film, viewport, t) => same FrameState.
import type { Film, LngLat, Vehicle, Viewport } from './types';

export type SegmentKind = 'intro' | 'hold' | 'move' | 'outro';

export interface Segment {
  kind: SegmentKind;
  /** seconds */
  start: number;
  end: number;
  /** hold: the stop held at */
  stopIndex?: number;
  /** move: the leg travelled */
  legIndex?: number;
}

export interface CameraState {
  center: LngLat;
  zoom: number;
  bearing: number;
  pitch: number;
}

export interface Timeline {
  /** Total seconds, including intro/outro. */
  duration: number;
  segments: Segment[];
  /** Meters per leg along its geometry. */
  legLengths: number[];
  totalDistance: number;
}

export interface FrameState {
  t: number;
  camera: CameraState;
  /** 0..1 drawn fraction per leg. */
  legProgress: number[];
  vehicle: { lngLat: LngLat; bearing: number; legIndex: number; kind: Vehicle; /** 0..1 lift for flights (peak mid-leg). */ altitude: number } | null;
  /** Number of stops already reached (stops[0..reachedStops-1] show labels/points). */
  reachedStops: number;
  /** Stop currently held at, if any. */
  activeStop: number | null;
  /** Meters travelled so far. */
  distanceSoFar: number;
  /** 0..1 opacity of the intro title card. */
  intro: number;
  /** 0..1 opacity of the outro recap card. */
  outro: number;
}

export function buildTimeline(_film: Film, _viewport: Viewport): Timeline {
  throw new Error('not implemented');
}

export function frameAt(_film: Film, _timeline: Timeline, _viewport: Viewport, _t: number): FrameState {
  throw new Error('not implemented');
}

/** Static overview: every leg drawn, camera fitting the whole route. Used while editing. */
export function overviewFrame(_film: Film, _viewport: Viewport): FrameState {
  throw new Error('not implemented');
}
