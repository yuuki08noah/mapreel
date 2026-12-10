import { describe, expect, it } from 'vitest';
import { RESOLUTION_SIZE } from '../core/defaults';
import type { Aspect, Resolution } from '../core/types';
import { avcCodecString, avcLevelIdc, videoBitrate } from './exportPlan';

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
