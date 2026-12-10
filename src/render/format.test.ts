import { describe, expect, it } from 'vitest';
import { distanceDecimals, formatDistance, metersToUnits } from './format';

describe('formatDistance', () => {
  it('groups thousands', () => {
    expect(formatDistance(0, 0)).toBe('0');
    expect(formatDistance(999.4, 0)).toBe('999');
    expect(formatDistance(999.5, 0)).toBe('1,000');
    expect(formatDistance(13102.6, 0)).toBe('13,103');
    expect(formatDistance(1234567, 0)).toBe('1,234,567');
  });

  it('keeps one decimal for short trips, carrying into the whole part', () => {
    expect(formatDistance(0, 1)).toBe('0.0');
    expect(formatDistance(8.44, 1)).toBe('8.4');
    expect(formatDistance(9.96, 1)).toBe('10.0');
    expect(formatDistance(1234.56, 1)).toBe('1,234.6');
  });

  it('never shows a negative distance', () => {
    expect(formatDistance(-0.3, 1)).toBe('0.0');
  });
});

describe('distance units', () => {
  it('converts metres to kilometres and miles', () => {
    expect(metersToUnits(1500, 'km')).toBe(1.5);
    expect(metersToUnits(1609.344, 'mi')).toBe(1);
  });

  it('uses a decimal only when the whole film is short', () => {
    expect(distanceDecimals(19.9)).toBe(1);
    expect(distanceDecimals(20)).toBe(0);
  });
});
