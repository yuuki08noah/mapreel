import { describe, expect, it } from 'vitest';
import type { Stop } from '../core/types';
import { formatDateRange, photoDateRange } from './dateRange';

function stop(photoIds: string[]): Stop {
  return { id: photoIds.join('+') || 'empty', name: '', lngLat: [0, 0], photoIds, pause: null, zoom: null };
}

const at = (year: number, month: number, day: number) => new Date(year, month - 1, day, 12).getTime();

describe('photoDateRange', () => {
  it('spans the earliest and latest capture time, ignoring photos without one', () => {
    const takenAt: Record<string, number | undefined> = { a: at(2026, 4, 9), b: undefined, c: at(2026, 4, 2), d: at(2026, 4, 21) };
    expect(photoDateRange([stop(['a', 'b']), stop([]), stop(['c', 'd', 'missing'])], (id) => takenAt[id])).toEqual({ from: at(2026, 4, 2), to: at(2026, 4, 21) });
  });

  it('is null when no photo has a capture time', () => {
    expect(photoDateRange([stop(['a']), stop([])], () => undefined)).toBeNull();
  });
});

describe('formatDateRange', () => {
  it('writes one day once', () => {
    expect(formatDateRange({ from: at(2026, 4, 2), to: at(2026, 4, 2) + 3_600_000 })).toBe('2026.04.02');
  });

  it('drops the repeated year inside one year', () => {
    expect(formatDateRange({ from: at(2026, 4, 2), to: at(2026, 4, 21) })).toBe('2026.04.02 – 04.21');
  });

  it('keeps both years across a new year', () => {
    expect(formatDateRange({ from: at(2025, 12, 28), to: at(2026, 1, 3) })).toBe('2025.12.28 – 2026.01.03');
  });
});
