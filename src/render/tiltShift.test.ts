import { afterEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { Context2D } from './canvasBuffer';
import { drawTiltShift } from './tiltShift';

interface FakeContext {
  filter?: string;
  filtersApplied: string[];
  globalCompositeOperation: string;
  fillStyle: unknown;
  drawImage: Mock;
  fillRect: Mock;
  createLinearGradient: () => { addColorStop: () => void };
}

/** A recording 2D context; `filter` exists only when the context type is meant to support it, as on a real browser. */
function fakeContext(withFilter: boolean): FakeContext {
  const filtersApplied: string[] = [];
  const context: FakeContext = {
    filtersApplied,
    globalCompositeOperation: 'source-over',
    fillStyle: '#000',
    drawImage: vi.fn(),
    fillRect: vi.fn(),
    createLinearGradient: () => ({ addColorStop: () => undefined }),
  };
  if (!withFilter) return context;
  let filter = 'none';
  Object.defineProperty(context, 'filter', {
    enumerable: true,
    get: () => filter,
    set: (value: string) => {
      filter = value;
      filtersApplied.push(value);
    },
  });
  return context;
}

interface ScratchCanvas {
  width: number;
  height: number;
  context: FakeContext;
}

/** Replaces OffscreenCanvas so every scratch surface the effect creates is recorded. */
function stubScratchCanvases(withFilter: boolean): ScratchCanvas[] {
  const created: ScratchCanvas[] = [];
  class RecordingOffscreenCanvas implements ScratchCanvas {
    readonly context = fakeContext(withFilter);
    constructor(readonly width: number, readonly height: number) {
      created.push(this);
    }
    getContext() {
      return this.context;
    }
  }
  vi.stubGlobal('OffscreenCanvas', RecordingOffscreenCanvas);
  return created;
}

const SOURCE = { source: true } as unknown as CanvasImageSource;

afterEach(() => vi.unstubAllGlobals());

describe('drawTiltShift', () => {
  it('blurs with ctx.filter on scratch contexts that have it', () => {
    const scratch = stubScratchCanvases(true);
    const output = fakeContext(true);
    drawTiltShift(output as unknown as Context2D, SOURCE, 1920, 1080);

    expect(scratch).toHaveLength(2);
    for (const band of scratch) {
      expect(band.context.filtersApplied.some((filter) => filter.startsWith('blur('))).toBe(true);
      expect(band.context.drawImage.mock.calls[0][0]).toBe(SOURCE);
    }
  });

  it('never trusts the output context for the scratch contexts: without their own filter each band uses the downsample blur', () => {
    const scratch = stubScratchCanvases(false);
    // The page canvas supports filters (colour grade), the OffscreenCanvas contexts do not.
    const output = fakeContext(true);
    drawTiltShift(output as unknown as Context2D, SOURCE, 1920, 1080);

    expect(output.filtersApplied).toContain('saturate(1.3) contrast(1.05)');
    const bands = scratch.filter((canvas) => canvas.width === 960);
    const softeners = scratch.filter((canvas) => canvas.width < 960);
    expect(bands).toHaveLength(2);
    expect(softeners).toHaveLength(2);
    for (const band of bands) {
      expect('filter' in band.context).toBe(false);
      // The band is filled from its small softener canvas, whose upscaling stands in for the blur.
      expect(softeners).toContain(band.context.drawImage.mock.calls[0][0]);
    }
    for (const softener of softeners) expect(softener.context.drawImage.mock.calls[0][0]).toBe(SOURCE);
    // Both bands still reach the output.
    expect(output.drawImage.mock.calls.map((call) => call[0])).toEqual([SOURCE, ...bands]);
  });
});
