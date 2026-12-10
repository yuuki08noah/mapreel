// OWNER: map agent. Wraps MapLibre; renders route, stops, vehicle, labels, country fill.
import type { Film, FilmSettings, MapStyleId, PhotoResolver } from '../core/types';
import type { FrameState } from '../core/timeline';

export interface MapStyleInfo {
  id: MapStyleId;
  label: string;
  /** true when the style needs network tiles (classic is fully local). */
  remote: boolean;
  /** Small preview swatch color for the picker. */
  swatch: string;
}

export const MAP_STYLES: MapStyleInfo[] = [];

export interface SceneOptions {
  container: HTMLElement;
  settings: FilmSettings;
  /** Editing mode: user can pan/zoom/click. Export/preview playback sets false. */
  interactive: boolean;
  /** Override devicePixelRatio (export uses it to hit an exact output size). */
  pixelRatio?: number;
  /** Required for export so the canvas can be read after render. */
  preserveDrawingBuffer?: boolean;
  photos?: PhotoResolver;
}

export class MapScene {
  /** Resolves once the style and custom layers are ready. */
  static async create(_opts: SceneOptions): Promise<MapScene> {
    throw new Error('not implemented');
  }
  /** Underlying maplibregl.Map (typed loosely so callers need not import maplibre). */
  get map(): unknown { throw new Error('not implemented'); }
  /** Applies style/projection/terrain/line/label changes; resolves when the new style is ready. */
  async setSettings(_s: FilmSettings): Promise<void> { throw new Error('not implemented'); }
  /** Replaces route, stop and photo data. Cheap to call on every edit. */
  setFilm(_film: Film): void { throw new Error('not implemented'); }
  /** Moves the camera and updates drawn progress + vehicle. Must be cheap: called every animation frame. */
  applyFrame(_f: FrameState): void { throw new Error('not implemented'); }
  /** Resolves when tiles for the current camera are loaded and a frame has been rendered. */
  async renderedIdle(_timeoutMs = 15000): Promise<void> { throw new Error('not implemented'); }
  getCanvas(): HTMLCanvasElement { throw new Error('not implemented'); }
  resize(): void { throw new Error('not implemented'); }
  /** Enables/disables user pan/zoom/rotate (off during playback). */
  setInteractive(_on: boolean): void { throw new Error('not implemented'); }
  /** Click on empty map in interactive mode. */
  onMapClick(_cb: (lngLat: [number, number]) => void): () => void { throw new Error('not implemented'); }
  /** Click on a stop point in interactive mode. */
  onStopClick(_cb: (stopIndex: number) => void): () => void { throw new Error('not implemented'); }
  destroy(): void { throw new Error('not implemented'); }
}
