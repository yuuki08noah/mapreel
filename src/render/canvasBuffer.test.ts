import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBuffer, supportsCanvasFilter, type Context2D } from './canvasBuffer';

const pageContext = { kind: 'page-2d' };

/** Stands in for `document`: hands out canvas elements whose 2D context is `pageContext`. */
function stubDocument(): void {
  vi.stubGlobal('document', {
    createElement: (tag: string) => ({ tag, width: 0, height: 0, getContext: () => pageContext }),
  });
}

afterEach(() => vi.unstubAllGlobals());

describe('createBuffer', () => {
  it('uses an OffscreenCanvas when it provides a 2D context', () => {
    const offscreenContext = { kind: 'offscreen-2d' };
    class WorkingOffscreenCanvas {
      constructor(readonly width: number, readonly height: number) {}
      getContext() {
        return offscreenContext;
      }
    }
    vi.stubGlobal('OffscreenCanvas', WorkingOffscreenCanvas);
    const buffer = createBuffer(320, 180);
    expect(buffer.canvas).toBeInstanceOf(WorkingOffscreenCanvas);
    expect(buffer.canvas).toMatchObject({ width: 320, height: 180 });
    expect(buffer.context).toBe(offscreenContext);
  });

  it('falls back to a canvas element when OffscreenCanvas exists without a usable 2D context', () => {
    class ContextlessOffscreenCanvas {
      getContext() {
        return null;
      }
    }
    vi.stubGlobal('OffscreenCanvas', ContextlessOffscreenCanvas);
    stubDocument();
    const buffer = createBuffer(320, 180);
    expect(buffer.canvas).toMatchObject({ tag: 'canvas', width: 320, height: 180 });
    expect(buffer.context).toBe(pageContext);
  });

  it('falls back when constructing or asking the OffscreenCanvas throws', () => {
    class ThrowingOffscreenCanvas {
      getContext(): never {
        throw new TypeError('2d is not supported here');
      }
    }
    vi.stubGlobal('OffscreenCanvas', ThrowingOffscreenCanvas);
    stubDocument();
    expect(createBuffer(8, 8).context).toBe(pageContext);
  });
});

describe('supportsCanvasFilter', () => {
  it('reads support from the context itself', () => {
    expect(supportsCanvasFilter({ filter: 'none' } as Context2D)).toBe(true);
    expect(supportsCanvasFilter({} as Context2D)).toBe(false);
  });
});
