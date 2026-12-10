import { describe, expect, it } from 'vitest';
import type { Corner } from '../core/types';
import { cornerAcross, cornerPlan } from './corners';

const CORNERS: Corner[] = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];

describe('cornerPlan', () => {
  it('keeps the caption in the bottom corner the stats panel leaves free', () => {
    expect(cornerPlan('bottom-right', null).caption).toBe('bottom-left');
    expect(cornerPlan('bottom-left', null).caption).toBe('bottom-right');
    expect(cornerPlan('top-left', null).caption).toBe('bottom-left');
    expect(cornerPlan(null, null).caption).toBe('bottom-left');
  });

  it('moves the caption to the top only when stats and logo hold both bottom corners', () => {
    expect(cornerPlan('bottom-left', 'bottom-right').caption).toBe('top-left');
    expect(cornerPlan('bottom-right', 'bottom-left').caption).toBe('top-left');
    expect(cornerPlan('top-right', 'bottom-left').caption).toBe('bottom-right');
  });

  it('never puts the caption or the credit on the stats or logo corner', () => {
    for (const stats of [...CORNERS, null]) {
      for (const logo of [...CORNERS, null]) {
        const plan = cornerPlan(stats, logo);
        for (const taken of [stats, logo]) {
          if (taken === null) continue;
          expect(plan.caption).not.toBe(taken);
          expect(plan.attribution).not.toBe(taken);
        }
      }
    }
  });

  it('stacks the logo only when it shares the stats corner', () => {
    expect(cornerPlan('top-right', 'top-right').logoStacked).toBe(true);
    expect(cornerPlan('top-right', 'top-left').logoStacked).toBe(false);
    expect(cornerPlan(null, 'top-right').logoStacked).toBe(false);
  });
});

describe('cornerAcross', () => {
  it('mirrors horizontally and stays on the same edge', () => {
    expect(cornerAcross('top-left')).toBe('top-right');
    expect(cornerAcross('bottom-right')).toBe('bottom-left');
  });
});
