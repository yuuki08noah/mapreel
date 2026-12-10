import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRateLimitedQueue } from './rateLimit';

describe('createRateLimitedQueue', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('starts the first task at once and spaces the following starts by the interval', async () => {
    const run = createRateLimitedQueue(1000);
    const startedAt: number[] = [];
    const origin = Date.now();
    const task = async (): Promise<number> => startedAt.push(Date.now() - origin);
    const all = Promise.all([run(task), run(task), run(task)]);
    await vi.advanceTimersByTimeAsync(5000);
    await all;
    expect(startedAt).toEqual([0, 1000, 2000]);
  });

  it('waits for a slow task to finish before starting the next', async () => {
    const run = createRateLimitedQueue(1000);
    const events: string[] = [];
    const slow = run(async () => {
      events.push('slow start');
      await new Promise((resolve) => setTimeout(resolve, 2500));
      events.push('slow end');
    });
    const next = run(async () => {
      events.push('next start');
    });
    await vi.advanceTimersByTimeAsync(5000);
    await Promise.all([slow, next]);
    expect(events).toEqual(['slow start', 'slow end', 'next start']);
  });

  it('rejects a task aborted while it waits, without running it or delaying the task behind it', async () => {
    const run = createRateLimitedQueue(1000);
    const origin = Date.now();
    const controller = new AbortController();
    const cancelledTask = vi.fn(async () => 'never');
    let lastStartedAt = -1;

    const first = run(async () => 'first');
    const cancelled = run(cancelledTask, controller.signal);
    const cancelledOutcome = expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
    const last = run(async () => {
      lastStartedAt = Date.now() - origin;
    });

    await vi.advanceTimersByTimeAsync(300);
    controller.abort();
    await cancelledOutcome;
    await vi.advanceTimersByTimeAsync(5000);
    await Promise.all([first, last]);
    expect(cancelledTask).not.toHaveBeenCalled();
    expect(lastStartedAt).toBe(1000);
  });

  it('passes a task failure to its caller and keeps serving the queue', async () => {
    const run = createRateLimitedQueue(10);
    const failed = expect(run(async () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    const following = run(async () => 'ok');
    await vi.advanceTimersByTimeAsync(100);
    await failed;
    expect(await following).toBe('ok');
  });
});
