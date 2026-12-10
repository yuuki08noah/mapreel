import type { Corner } from '../core/types';

export interface CornerPlan {
  /** Where the stop caption sits: a corner neither the stats panel nor the logo holds, bottom corners first. */
  caption: Corner;
  /** Corner whose edge band carries the map credit; never the stats or logo corner. */
  attribution: Corner;
  /** The logo was asked into the stats corner and is drawn next to the panel instead of on top of it. */
  logoStacked: boolean;
}

const CORNERS: readonly Corner[] = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];
const CAPTION_PREFERENCE: readonly Corner[] = ['bottom-left', 'bottom-right', 'top-left', 'top-right'];
const ATTRIBUTION_PREFERENCE: readonly Corner[] = ['bottom-right', 'bottom-left', 'top-right', 'top-left'];
const NO_CORNER = CORNERS.length;
const CHOICES = CORNERS.length + 1;

function firstFree(preference: readonly Corner[], stats: Corner | null, logo: Corner | null): Corner {
  for (const corner of preference) if (corner !== stats && corner !== logo) return corner;
  return preference[0];
}

// Every combination is decided up front so the per-frame lookup allocates nothing.
const PLANS: CornerPlan[] = [];
for (let statsIndex = 0; statsIndex < CHOICES; statsIndex++) {
  for (let logoIndex = 0; logoIndex < CHOICES; logoIndex++) {
    const stats = statsIndex === NO_CORNER ? null : CORNERS[statsIndex];
    const logo = logoIndex === NO_CORNER ? null : CORNERS[logoIndex];
    PLANS.push({
      caption: firstFree(CAPTION_PREFERENCE, stats, logo),
      attribution: firstFree(ATTRIBUTION_PREFERENCE, stats, logo),
      logoStacked: logo !== null && logo === stats,
    });
  }
}

function choiceIndex(corner: Corner | null): number {
  return corner === null ? NO_CORNER : CORNERS.indexOf(corner);
}

/** Decides who gets which corner. Pass null for an element that is not drawn. */
export function cornerPlan(stats: Corner | null, logo: Corner | null): CornerPlan {
  return PLANS[choiceIndex(stats) * CHOICES + choiceIndex(logo)];
}

export function isLeftCorner(corner: Corner): boolean {
  return corner === 'top-left' || corner === 'bottom-left';
}

export function isTopCorner(corner: Corner): boolean {
  return corner === 'top-left' || corner === 'top-right';
}

/** The corner on the same edge row, other side. */
export function cornerAcross(corner: Corner): Corner {
  switch (corner) {
    case 'top-left': return 'top-right';
    case 'top-right': return 'top-left';
    case 'bottom-left': return 'bottom-right';
    case 'bottom-right': return 'bottom-left';
  }
}
