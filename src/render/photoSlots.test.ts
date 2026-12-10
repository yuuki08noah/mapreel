import { describe, expect, it } from 'vitest';
import { MIN_PHOTO_SECONDS, photoSlotAt, photoSlotCount } from './photoSlots';

describe('photoSlotCount', () => {
  it('gives every photo a turn when the hold is long enough', () => {
    expect(photoSlotCount(4, 5)).toBe(5);
    expect(photoSlotCount(MIN_PHOTO_SECONDS * 3, 3)).toBe(3);
  });

  it('shows only as many photos as fit at the minimum turn length', () => {
    // 100 photos on a two-second hold (four seconds at double pace): four turns, not 100 turns of 0.6 frames each.
    expect(photoSlotCount(2, 100)).toBe(4);
    expect(photoSlotCount(1.2, 10)).toBe(2);
  });

  it('always shows one photo, however short the hold', () => {
    expect(photoSlotCount(0.1, 3)).toBe(1);
    expect(photoSlotCount(0, 1)).toBe(1);
    expect(photoSlotCount(3, 0)).toBe(0);
  });

  it('never leaves a turn shorter than the minimum', () => {
    for (const hold of [0.3, 0.9, 1.4, 2.5, 4, 7.3]) {
      for (const photos of [1, 2, 7, 40]) {
        const slots = photoSlotCount(hold, photos);
        if (slots > 1) expect(hold / slots).toBeGreaterThanOrEqual(MIN_PHOTO_SECONDS - 1e-6);
      }
    }
  });
});

describe('photoSlotAt', () => {
  it('walks the turns in order and stays on the last one at the end of the hold', () => {
    expect(photoSlotAt(0, 3, 3)).toBe(0);
    expect(photoSlotAt(0.99, 3, 3)).toBe(0);
    expect(photoSlotAt(1.01, 3, 3)).toBe(1);
    expect(photoSlotAt(2.5, 3, 3)).toBe(2);
    expect(photoSlotAt(3, 3, 3)).toBe(2);
    expect(photoSlotAt(-0.2, 3, 3)).toBe(0);
  });
});
