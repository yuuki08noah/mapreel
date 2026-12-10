import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { settledWithinLimits, styleLoaded, type StyleEvents } from './startup';

type Listener = (event: { error?: { message?: string } | null }) => void;

class FakeMap implements StyleEvents {
  readonly listeners = new Map<string, Set<Listener>>();

  on(type: string, listener: Listener): void {
    let set = this.listeners.get(type);
    if (!set) this.listeners.set(type, (set = new Set()));
    set.add(listener);
  }

  off(type: string, listener: Listener): void {
    this.listeners.get(type)?.delete(listener);
  }

  fire(type: string, event: { error?: { message?: string } | null } = {}): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener(event);
  }

  listenerCount(): number {
    let count = 0;
    for (const set of this.listeners.values()) count += set.size;
    return count;
  }
}

describe('styleLoaded', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('resolves when the style loads and stops listening', async () => {
    const map = new FakeMap();
    const waiting = styleLoaded(map, { timeoutMs: 1000 });
    map.fire('style.load');
    await expect(waiting).resolves.toBeUndefined();
    expect(map.listenerCount()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('rejects with the reason when the style is refused before it loads', async () => {
    const map = new FakeMap();
    const waiting = styleLoaded(map, { timeoutMs: 1000 });
    map.fire('error', { error: { message: 'layers[3]: source "missing" not found' } });
    await expect(waiting).rejects.toThrow('source "missing" not found');
    expect(map.listenerCount()).toBe(0);
  });

  it('ignores a style that loads after the wait already failed', async () => {
    const map = new FakeMap();
    const waiting = styleLoaded(map, { timeoutMs: 1000 });
    map.fire('error', { error: null });
    map.fire('style.load');
    await expect(waiting).rejects.toThrow('map style failed to load');
  });

  it('rejects when the style never loads', async () => {
    const map = new FakeMap();
    const waiting = styleLoaded(map, { timeoutMs: 20000 });
    const outcome = expect(waiting).rejects.toThrow('did not finish within 20000 ms');
    await vi.advanceTimersByTimeAsync(20000);
    await outcome;
    expect(map.listenerCount()).toBe(0);
  });

  it('keeps waiting past the deadline while paused, then fails once it runs out unpaused', async () => {
    const map = new FakeMap();
    let hidden = true;
    let failed = false;
    const waiting = styleLoaded(map, { timeoutMs: 1000, paused: () => hidden });
    waiting.catch(() => {
      failed = true;
    });
    await vi.advanceTimersByTimeAsync(3500);
    expect(failed).toBe(false);
    hidden = false;
    await vi.advanceTimersByTimeAsync(1000);
    expect(failed).toBe(true);
  });

  it('rejects with the abort reason and stops listening when cancelled', async () => {
    const map = new FakeMap();
    const controller = new AbortController();
    const waiting = styleLoaded(map, { timeoutMs: 1000, signal: controller.signal });
    const reason = new Error('export cancelled');
    controller.abort(reason);
    await expect(waiting).rejects.toBe(reason);
    expect(map.listenerCount()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('never starts listening when already cancelled', async () => {
    const map = new FakeMap();
    const controller = new AbortController();
    controller.abort(new Error('gone'));
    await expect(styleLoaded(map, { timeoutMs: 1000, signal: controller.signal })).rejects.toThrow('gone');
    expect(map.listenerCount()).toBe(0);
  });
});

describe('settledWithinLimits', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('passes the result of work that finishes in time', async () => {
    await expect(settledWithinLimits(Promise.resolve('style'), { timeoutMs: 50 }, 'download')).resolves.toBe('style');
  });

  it('fails when the work outlasts the limit', async () => {
    const never = new Promise<string>(() => {});
    const outcome = expect(settledWithinLimits(never, { timeoutMs: 50 }, 'map style download')).rejects.toThrow('map style download did not finish');
    await vi.advanceTimersByTimeAsync(50);
    await outcome;
  });
});
