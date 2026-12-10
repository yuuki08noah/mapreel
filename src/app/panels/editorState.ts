// Store access shared by the panels: slice selectors that never allocate while their slice is unchanged
// (the playhead writes to the store every frame during preview), and action shorthands that need no subscription.
import { useRef } from 'react';
import type { FilmSettings } from '../../core/types';
import { useEditor, type LegPatch, type Selection, type StopPatch, type Tab } from '../store';

/** Subscribes to the listed settings only. `keys` must be a module-level constant. Null while no film is open. */
export function useSettings<K extends keyof FilmSettings>(keys: readonly K[]): Pick<FilmSettings, K> | null {
  const cacheRef = useRef<{ source: FilmSettings; slice: Pick<FilmSettings, K> } | null>(null);
  return useEditor((state) => {
    const settings = state.film?.settings;
    if (!settings) return null;
    const cached = cacheRef.current;
    if (cached) {
      if (cached.source === settings) return cached.slice;
      let unchanged = true;
      for (let index = 0; index < keys.length; index += 1) {
        if (cached.slice[keys[index]] !== settings[keys[index]]) {
          unchanged = false;
          break;
        }
      }
      if (unchanged) {
        cached.source = settings;
        return cached.slice;
      }
    }
    const slice = {} as Pick<FilmSettings, K>;
    for (let index = 0; index < keys.length; index += 1) slice[keys[index]] = settings[keys[index]];
    cacheRef.current = { source: settings, slice };
    return slice;
  });
}

export function setSettings(patch: Partial<FilmSettings>): void {
  useEditor.getState().setSettings(patch);
}

export function updateStop(index: number, patch: StopPatch): void {
  useEditor.getState().updateStop(index, patch);
}

export function updateLeg(index: number, patch: LegPatch): void {
  useEditor.getState().updateLeg(index, patch);
}

export function select(selection: Selection): void {
  useEditor.getState().select(selection);
}

export function setTab(tab: Tab): void {
  useEditor.getState().setTab(tab);
}
