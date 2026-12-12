export type RateLimitedRun = <Result>(task: () => Promise<Result>, signal?: AbortSignal) => Promise<Result>;

interface QueuedTask {
  start: () => Promise<void>;
  cancelled: boolean;
}

/** Runs tasks one at a time with at least `minimumIntervalMs` between starts.
 *  A task aborted while it waits leaves the queue without using a slot. */
export function createRateLimitedQueue(minimumIntervalMs: number): RateLimitedRun {
  const queue: QueuedTask[] = [];
  let draining = false;
  let lastStartedAt = -Infinity;

  async function drain(): Promise<void> {
    draining = true;
    for (let entry = queue.shift(); entry; entry = queue.shift()) {
      if (entry.cancelled) continue;
      const waitMs = lastStartedAt + minimumIntervalMs - Date.now();
      if (waitMs > 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, waitMs));
        if (entry.cancelled) continue;
      }
      lastStartedAt = Date.now();
      await entry.start();
    }
    draining = false;
  }

  return (task, signal) =>
    new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(signal.reason);
        return;
      }
      const onAbort = (): void => {
        entry.cancelled = true;
        reject(signal?.reason);
      };
      const entry: QueuedTask = {
        cancelled: false,
        start: async () => {
          signal?.removeEventListener('abort', onAbort);
          try {
            resolve(await task());
          } catch (error) {
            reject(error);
          }
        },
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      queue.push(entry);
      if (!draining) void drain();
    });
}

export function createConcurrentQueue(maximumConcurrent: number): RateLimitedRun {
  const queue: QueuedTask[] = [];
  let activeCount = 0;

  function drain(): void {
    while (activeCount < maximumConcurrent) {
      const entry = queue.shift();
      if (!entry) return;
      if (entry.cancelled) continue;
      activeCount++;
      void entry.start().finally(() => {
        activeCount--;
        drain();
      });
    }
  }

  return (task, signal) =>
    new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(signal.reason);
        return;
      }
      const onAbort = (): void => {
        entry.cancelled = true;
        reject(signal?.reason);
      };
      const entry: QueuedTask = {
        cancelled: false,
        start: async () => {
          try {
            resolve(await task());
          } catch (error) {
            reject(error);
          } finally {
            signal?.removeEventListener('abort', onAbort);
          }
        },
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      queue.push(entry);
      drain();
    });
}
