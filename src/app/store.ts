// OWNER: editor-core agent (implements). Other UI code only imports `useEditor` and the types below.
import { create } from 'zustand';
import type { Film, FilmSettings, Leg, PhotoRecord, Stop } from '../core/types';
import type { Place } from '../services/geocode';
import type { ImportedStop } from '../services/importers';

export type Tab = 'route' | 'style' | 'timing' | 'titles' | 'export';
export type Selection = { kind: 'stop'; index: number } | { kind: 'leg'; index: number } | null;
export type LegPatch = Partial<Pick<Leg, 'mode' | 'vehicle' | 'duration' | 'zoom' | 'camera'>>;
export type StopPatch = Partial<Pick<Stop, 'name' | 'lngLat' | 'pause' | 'zoom' | 'caption' | 'photoIds'>>;

export interface EditorState {
  film: Film | null;
  /** Photo metadata for the open film, by id. */
  photos: Record<string, PhotoRecord>;
  selection: Selection;
  tab: Tab;
  /** Preview playback. `time` is the playhead in seconds. */
  playing: boolean;
  time: number;
  canUndo: boolean;
  canRedo: boolean;
  /** Last user-facing error (routing/import), cleared by `dismissError`. */
  error: string | null;

  openFilm(id: string): Promise<void>;
  createFilm(name?: string): Promise<string>;
  closeFilm(): void;
  rename(name: string): void;

  /** Inserts a stop (end by default) and (re)routes the affected legs. */
  addPlace(place: Place, at?: number): void;
  /** Appends imported stops; optional pre-routed geometries for the new legs between them. */
  addImported(stops: ImportedStop[], legGeometries?: (Stop['lngLat'][] | undefined)[], photos?: PhotoRecord[]): Promise<void>;
  removeStop(index: number): void;
  moveStop(from: number, to: number): void;
  updateStop(index: number, patch: StopPatch): void;
  /** Changing `mode` re-routes the leg and resets vehicle to the mode default unless `vehicle` is also given. */
  updateLeg(index: number, patch: LegPatch): void;
  setSettings(patch: Partial<FilmSettings>): void;

  select(sel: Selection): void;
  setTab(tab: Tab): void;
  setPlaying(playing: boolean): void;
  seek(time: number): void;
  undo(): void;
  redo(): void;
  dismissError(): void;
}

export const useEditor = create<EditorState>()(() => {
  throw new Error('not implemented');
});
