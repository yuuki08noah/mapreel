import { describe, expect, it } from 'vitest';
import type { OverlayContext } from './overlay';
import { dodgeLogo, type LogoZone } from './overlayKit';

// A 1080p frame at scale 2: clearance is 40 device pixels, the frame margin 48.
const FRAME = { width: 1920, height: 1080, scale: 2 } as OverlayContext;

function zone(overrides: Partial<LogoZone>): LogoZone {
  return { active: true, left: false, top: true, width: 300, height: 300, ...overrides };
}

describe('dodgeLogo', () => {
  it('leaves the block alone without a logo', () => {
    expect(dodgeLogo(FRAME, zone({ active: false }), 0, 1920, 0, 1080)).toBe(0);
  });

  it('leaves the block alone when it ends short of the logo sideways', () => {
    // Logo in the top-right corner, block on the left half of the frame.
    expect(dodgeLogo(FRAME, zone({}), 100, 900, 200, 500)).toBe(0);
    expect(dodgeLogo(FRAME, zone({ left: true }), 400, 1900, 200, 500)).toBe(0);
  });

  it('moves the block down from a top logo by exactly the overlap plus clearance', () => {
    expect(dodgeLogo(FRAME, zone({}), 100, 1800, 250, 600)).toBe(300 + 40 - 250);
    expect(dodgeLogo(FRAME, zone({}), 100, 1800, 400, 600)).toBe(0);
  });

  it('moves the block up from a bottom logo', () => {
    // The logo's zone starts at y = 1080 - 300; with clearance the block may reach y = 740.
    expect(dodgeLogo(FRAME, zone({ top: false, left: true }), 100, 900, 500, 800)).toBe(-60);
    expect(dodgeLogo(FRAME, zone({ top: false, left: true }), 100, 900, 300, 700)).toBe(0);
  });

  it('never pushes the block past the opposite frame margin', () => {
    // Needs 290 down but only 1080 - 48 - 1000 = 32 is free below.
    expect(dodgeLogo(FRAME, zone({}), 100, 1800, 50, 1000)).toBe(32);
    expect(dodgeLogo(FRAME, zone({ top: false }), 100, 1800, 60, 1030)).toBe(-12);
    expect(dodgeLogo(FRAME, zone({}), 100, 1800, 20, 1060)).toBe(0);
  });
});
