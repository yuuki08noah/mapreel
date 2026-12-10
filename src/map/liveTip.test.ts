import { describe, expect, it } from 'vitest';
import type { LngLat } from '../core/types';
import { copyMark, planTipPatch, type LiveMark, type TipPatch } from './liveTip';
import { PartialPath, buildLegPath, type LegPath } from './routeGeometry';

const equator = (longitudes: number[]): LngLat[] => longitudes.map((longitude) => [longitude, 0]);

function emptyPatch(): TipPatch {
  return { path: null, from: [0, 0], fromVertex: 0, toVertex: 0, to: [0, 0] };
}

/** The mark a live line carries once the map has drawn `partial` as it is now. */
function markOf(path: LegPath, partial: PartialPath): LiveMark {
  return { path, vertex: partial.lastVertex, distance: partial.distance, tip: [partial.tip[0], partial.tip[1]] };
}

/** Longitudes the patch draws through, start to tip. */
function stretch(patch: TipPatch): number[] | null {
  if (!patch.path) return null;
  const between = patch.path.coordinates.slice(patch.fromVertex + 1, patch.toVertex + 1).map((point) => point[0]);
  return [patch.from[0], ...between, patch.to[0]];
}

describe('planTipPatch', () => {
  const path = buildLegPath(equator([0, 10, 20, 30, 40]));

  it('covers the stretch from the tip on screen through the passed vertices to the new tip', () => {
    const partial = new PartialPath();
    partial.reset(path);
    partial.update(0.125);
    const landed = markOf(path, partial);
    partial.update(0.625);
    const patch = emptyPatch();
    planTipPatch(patch, path, partial, landed);
    expect(stretch(patch)).toEqual([5, 10, 20, 25]);
  });

  it('draws the leg from its start while nothing of it is on screen', () => {
    const partial = new PartialPath();
    partial.reset(path);
    partial.update(0.3);
    const otherLeg = buildLegPath(equator([100, 110]));
    const patch = emptyPatch();
    planTipPatch(patch, path, partial, { path: otherLeg, vertex: 0, distance: 1e9, tip: [105, 0] });
    expect(stretch(patch)).toEqual([0, 10, 12]);
    planTipPatch(patch, path, partial, { path: null, vertex: 0, distance: 0, tip: [0, 0] });
    expect(stretch(patch)).toEqual([0, 10, 12]);
  });

  it('adds nothing when the line on screen already reaches past the tip', () => {
    const partial = new PartialPath();
    partial.reset(path);
    partial.update(0.8);
    const landed = markOf(path, partial);
    partial.update(0.4);
    const patch = emptyPatch();
    planTipPatch(patch, path, partial, landed);
    expect(patch.path).toBeNull();
  });

  it('starts at the new window when an earlier piece of the leg was handed to the trail', () => {
    const partial = new PartialPath();
    partial.reset(path);
    partial.update(0.45);
    const landed = markOf(path, partial);
    // The live line now starts at vertex 2; the tip on screen (18) lies before it.
    partial.update(0.7, null, 2);
    const patch = emptyPatch();
    planTipPatch(patch, path, partial, landed);
    expect(stretch(patch)).toEqual([20, 28]);
  });

  it('ends at the vehicle position the live line was cut to', () => {
    const partial = new PartialPath();
    partial.reset(path);
    partial.update(0.25);
    const landed = markOf(path, partial);
    partial.update(0.3, [12.5, 0.2]);
    const patch = emptyPatch();
    planTipPatch(patch, path, partial, landed);
    expect(patch.to).toEqual([12.5, 0.2]);
    expect(stretch(patch)).toEqual([10, 12.5]);
  });

  it('clears the patch when no stretch is wanted', () => {
    const partial = new PartialPath();
    partial.reset(path);
    partial.update(0.5);
    const patch = emptyPatch();
    planTipPatch(patch, path, partial, { path: null, vertex: 0, distance: 0, tip: [0, 0] });
    expect(patch.path).toBe(path);
    planTipPatch(patch, null, partial, markOf(path, partial));
    expect(patch.path).toBeNull();
  });
});

describe('copyMark', () => {
  it('copies the tip by value, so the source can keep moving', () => {
    const path = buildLegPath(equator([0, 10]));
    const source: LiveMark = { path, vertex: 3, distance: 42, tip: [1, 2] };
    const target: LiveMark = { path: null, vertex: 0, distance: 0, tip: [0, 0] };
    copyMark(source, target);
    source.tip[0] = 9;
    expect(target).toEqual({ path, vertex: 3, distance: 42, tip: [1, 2] });
  });
});
