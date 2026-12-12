import { describe, expect, it } from 'vitest';
import { formatBytes, formatClock, formatRemaining, sanitizeFileName } from './format';

describe('formatClock', () => {
  it('rounds to whole seconds and carries into minutes and hours', () => {
    expect(formatClock(0)).toBe('0:00');
    expect(formatClock(59.6)).toBe('1:00');
    expect(formatClock(75.4)).toBe('1:15');
    expect(formatClock(3725)).toBe('1:02:05');
  });

  it('never shows a negative time', () => {
    expect(formatClock(-3)).toBe('0:00');
  });
});

describe('formatRemaining', () => {
  it('drops the seconds part on whole minutes', () => {
    expect(formatRemaining(0.2, 'en')).toBe('Almost done');
    expect(formatRemaining(12.3, 'en')).toBe('About 12s left');
    expect(formatRemaining(120, 'en')).toBe('About 2 min left');
    expect(formatRemaining(80, 'en')).toBe('About 1 min 20s left');
  });

  it('reads the same in Korean', () => {
    expect(formatRemaining(0.2, 'ko')).toBe('곧 끝나요');
    expect(formatRemaining(12.3, 'ko')).toBe('약 12초 남음');
    expect(formatRemaining(120, 'ko')).toBe('약 2분 남음');
    expect(formatRemaining(80, 'ko')).toBe('약 1분 20초 남음');
  });
});

describe('formatBytes', () => {
  it('picks the unit by magnitude', () => {
    expect(formatBytes(400)).toBe('1 KB');
    expect(formatBytes(24_300_000)).toBe('24.3 MB');
    expect(formatBytes(240_000_000)).toBe('240 MB');
    expect(formatBytes(1_250_000_000)).toBe('1.3 GB');
  });
});

describe('sanitizeFileName', () => {
  it('replaces characters that file systems reject', () => {
    expect(sanitizeFileName('도쿄/오사카: 3박 4일?')).toBe('도쿄-오사카- 3박 4일');
    expect(sanitizeFileName('a\\b|c*d')).toBe('a-b-c-d');
  });

  it('trims dots and spaces that Windows strips from the ends', () => {
    expect(sanitizeFileName('  여름 여행.  ')).toBe('여름 여행');
  });

  it('falls back when nothing usable is left', () => {
    expect(sanitizeFileName('')).toBe('mapreel');
    expect(sanitizeFileName(' ... ')).toBe('mapreel');
    expect(sanitizeFileName('///')).toBe('mapreel');
  });

  it('caps very long names', () => {
    expect(sanitizeFileName('가'.repeat(500)).length).toBe(120);
  });
});
