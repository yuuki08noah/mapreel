import type { LngLat } from '../core/types';
import type { LegPath, PartialPath } from './routeGeometry';

/** How far along the active leg a version of the live line reaches. */
export interface LiveMark {
  path: LegPath | null;
  /** Last path vertex before the tip. */
  vertex: number;
  /** Meters from the start of the path to the tip. */
  distance: number;
  tip: LngLat;
}

/** The stretch of the active leg behind its tip that the map's own line has not drawn yet. */
export interface TipPatch {
  /** Leg being drawn; null when there is nothing to add. */
  path: LegPath | null;
  /** Where the stretch starts, followed by path vertices `fromVertex + 1 .. toVertex`, then `to`. */
  from: LngLat;
  fromVertex: number;
  toVertex: number;
  to: LngLat;
}

export function copyMark(from: LiveMark, to: LiveMark): void {
  to.path = from.path;
  to.vertex = from.vertex;
  to.distance = from.distance;
  to.tip[0] = from.tip[0];
  to.tip[1] = from.tip[1];
}

/**
 * Works out the stretch between what the map's line shows (`landed`) and where the leg is drawn to now (`drawn`),
 * writing it into `patch`. `path` is the leg being drawn, or null when no stretch is wanted.
 */
export function planTipPatch(patch: TipPatch, path: LegPath | null, drawn: PartialPath, landed: LiveMark): void {
  const sameLeg = landed.path === path;
  // A line that already reaches past the tip (scrubbing backwards) has nothing to add.
  if (!path || path.coordinates.length < 2 || (sameLeg && landed.distance > drawn.distance)) {
    patch.path = null;
    return;
  }
  patch.path = path;
  patch.toVertex = drawn.lastVertex;
  patch.to[0] = drawn.tip[0];
  patch.to[1] = drawn.tip[1];
  if (sameLeg && landed.vertex >= drawn.firstVertex) {
    patch.fromVertex = landed.vertex;
    patch.from[0] = landed.tip[0];
    patch.from[1] = landed.tip[1];
    return;
  }
  // Nothing of the stretch the live line now holds is on screen: the leg just started, the camera jumped into
  // it, or an earlier piece was just handed over to the trail.
  const start = path.coordinates[drawn.firstVertex];
  patch.fromVertex = drawn.firstVertex;
  patch.from[0] = start[0];
  patch.from[1] = start[1];
}
