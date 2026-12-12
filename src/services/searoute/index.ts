// Boat routes along the bundled sea-lane network (Eurostat MARNET, EUPL-1.2; see scripts/build-searoute.mjs).
// The network and the land map it is checked against load with the first boat leg; the map is the one the editor already shows.
import atlasUrl from 'world-atlas/countries-50m.json?url';
import type { LngLat } from '../../core/types';
import type { LandTopology } from './land';
import type { SeaRouter } from './router';

let loading: Promise<SeaRouter> | null = null;

/** Rejects when the network or the land map cannot be fetched; the next call tries again. */
function loadSeaRouter(): Promise<SeaRouter> {
  loading ??= Promise.all([
    // A chunk of its own: the network downloads with the first boat leg, not with the editor.
    import('./seaRouter'),
    fetch(atlasUrl).then((response) => {
      if (!response.ok) throw new Error(`Land map HTTP ${response.status}`);
      return response.json() as Promise<LandTopology>;
    }),
  ]).then(
    ([chunk, atlas]) => chunk.createSeaRouter(atlas),
    (error: unknown) => {
      loading = null;
      throw error;
    },
  );
  return loading;
}

/** The way a boat goes, both ends exact and longitudes continuous from `from`'s; null when no lane joins the two. */
export async function routeSea(from: LngLat, to: LngLat): Promise<LngLat[] | null> {
  return (await loadSeaRouter()).route(from, to);
}
