import { describe, expect, it } from 'vitest';
import { RESOLUTION_SIZE } from '../core/defaults';
import type { Aspect, Resolution } from '../core/types';
import { avcCodecString, avcLevelIdc, memoryExportLimit, planExportStorage, videoBitrate } from './exportPlan';

function levelFor(resolution: Resolution, aspect: Aspect, fps: number): string {
  const { width, height } = RESOLUTION_SIZE(resolution, aspect);
  return avcCodecString('6400', avcLevelIdc(width, height, fps, videoBitrate(width, height, fps)));
}

describe('avcLevelIdc', () => {
  it('picks the lowest level that admits the frame size at 30 fps', () => {
    expect(levelFor(720, '16:9', 30)).toBe('avc1.64001f');
    expect(levelFor(1080, '16:9', 30)).toBe('avc1.640028');
    expect(levelFor(1440, '16:9', 30)).toBe('avc1.640032');
    expect(levelFor(2160, '16:9', 30)).toBe('avc1.640033');
  });

  it('raises the level for 60 fps, which the frame size alone would under-declare', () => {
    expect(levelFor(720, '16:9', 60)).toBe('avc1.640020');
    expect(levelFor(1080, '16:9', 60)).toBe('avc1.64002a');
    expect(levelFor(1440, '16:9', 60)).toBe('avc1.640033');
    expect(levelFor(2160, '16:9', 60)).toBe('avc1.640034');
  });

  it('treats portrait like landscape and gives square frames their own, lower level', () => {
    expect(levelFor(2160, '9:16', 30)).toBe(levelFor(2160, '16:9', 30));
    expect(levelFor(1080, '1:1', 30)).toBe('avc1.640020');
  });

  it('raises the level when the bitrate exceeds what the frame size level allows', () => {
    expect(avcLevelIdc(1920, 1080, 30, 20_000_000)).toBe(0x28);
    expect(avcLevelIdc(1920, 1080, 30, 30_000_000)).toBe(0x29);
  });
});

describe('videoBitrate', () => {
  it('matches the tuned 16:9 targets', () => {
    expect(videoBitrate(1920, 1080, 30)).toBe(12_000_000);
    expect(videoBitrate(1920, 1080, 60)).toBe(20_000_000);
    expect(videoBitrate(3840, 2160, 30)).toBe(45_000_000);
  });

  it('is orientation-independent and lower for square frames', () => {
    expect(videoBitrate(1080, 1920, 30)).toBe(videoBitrate(1920, 1080, 30));
    expect(videoBitrate(1080, 1080, 30)).toBeLessThan(videoBitrate(1920, 1080, 30));
    expect(videoBitrate(1080, 1080, 30)).toBeGreaterThan(videoBitrate(1920, 1080, 30) / 2);
  });
});

describe('memoryExportLimit', () => {
  it('scales with device memory and stays conservative when the browser reports none', () => {
    expect(memoryExportLimit(8)).toBe(1.5 * 1024 ** 3);
    expect(memoryExportLimit(4)).toBe(768 * 1024 ** 2);
    expect(memoryExportLimit(undefined)).toBeLessThan(memoryExportLimit(4));
    expect(memoryExportLimit(0.25)).toBe(memoryExportLimit(1));
    expect(memoryExportLimit(32)).toBe(memoryExportLimit(8));
  });
});

describe('planExportStorage', () => {
  const megabytes = (count: number) => count * 1024 ** 2;

  it('keeps small exports in memory without comment, wherever they run', () => {
    expect(planExportStorage(megabytes(40), true, 8)).toEqual({ mode: 'memory', allowed: true, warning: null });
    expect(planExportStorage(megabytes(40), false, 2)).toEqual({ mode: 'memory', allowed: true, warning: null });
  });

  it('streams large exports to disk when the browser can, however large', () => {
    expect(planExportStorage(megabytes(1200), true, 8)).toEqual({ mode: 'disk', allowed: true, warning: null });
    expect(planExportStorage(megabytes(40_000), true, 4)).toEqual({ mode: 'disk', allowed: true, warning: null });
  });

  it('warns before a large in-memory export and refuses one past the limit', () => {
    const risky = planExportStorage(megabytes(600), false, 4);
    expect(risky.mode).toBe('memory');
    expect(risky.allowed).toBe(true);
    expect(risky.warning?.en).toMatch(/memory/);
    expect(risky.warning?.ko).toMatch(/메모리/);

    // A two-minute 4K film at 45 Mbit/s on a 4 GB phone: refused up front instead of failing after every frame was rendered.
    const tooLarge = planExportStorage((45_000_000 * 150) / 8, false, 4);
    expect(tooLarge.allowed).toBe(false);
    expect(tooLarge.warning?.en).toContain('768MB');
    expect(tooLarge.warning?.ko).toContain('768MB');
  });
});
