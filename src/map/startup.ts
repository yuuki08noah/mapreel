/** How long a startup step may take and what can cancel it. */
export interface StartupLimits {
  signal?: AbortSignal;
  timeoutMs: number;
  /** While this returns true an expired timer is restarted instead of failing the step (a hidden tab gets no frames to load a style with). */
  paused?: () => boolean;
}

/** A paused wait looks again at least this far apart, however little time it had left. */
const PAUSED_RECHECK_MS = 1000;

/** The part of a MapLibre map the startup wait listens to; small enough to fake in tests. */
export interface StyleEvents {
  on(type: 'style.load' | 'error', listener: (event: StyleEvent) => void): unknown;
  off(type: 'style.load' | 'error', listener: (event: StyleEvent) => void): unknown;
}

interface StyleEvent {
  error?: { message?: string } | null;
}

/**
 * Runs `attach` until it resolves, rejects, is aborted or runs out of time, whichever comes first, and detaches it
 * exactly once. `attach` returns its own cleanup.
 */
export function withinLimits<Result>(
  limits: StartupLimits,
  step: string,
  attach: (resolve: (result: Result) => void, reject: (reason: unknown) => void) => () => void,
): Promise<Result> {
  const { signal, timeoutMs, paused } = limits;
  // The executor form keeps the abort check, the timer and the listeners in one scope.
  return new Promise<Result>((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    let settled = false;
    let detach: (() => void) | null = null;
    let timer: ReturnType<typeof setTimeout>;
    const finish = (complete: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      detach?.();
      complete();
    };
    const onAbort = (): void => finish(() => reject(signal?.reason));
    const onTimeout = (): void => {
      if (paused?.()) {
        timer = setTimeout(onTimeout, Math.max(timeoutMs, PAUSED_RECHECK_MS));
        return;
      }
      finish(() => reject(new Error(`${step} did not finish within ${Math.round(timeoutMs)} ms`)));
    };
    timer = setTimeout(onTimeout, timeoutMs);
    signal?.addEventListener('abort', onAbort, { once: true });
    const cleanup = attach(
      (result) => finish(() => resolve(result)),
      (reason) => finish(() => reject(reason)),
    );
    if (settled) cleanup();
    else detach = cleanup;
  });
}

/** Waits for work that cannot be cancelled itself; when the limits end first the work is simply left behind. */
export function settledWithinLimits<Result>(work: Promise<Result>, limits: StartupLimits, step: string): Promise<Result> {
  return withinLimits<Result>(limits, step, (resolve, reject) => {
    work.then(resolve, reject);
    return () => {};
  });
}

/**
 * Resolves when the map's style has loaded. MapLibre reports a style it rejects (validation, a failed request) as an
 * `error` event and then never fires `style.load`, so any error before the style is ready fails the wait.
 */
export function styleLoaded(map: StyleEvents, limits: StartupLimits): Promise<void> {
  return withinLimits<void>(limits, 'map style', (resolve, reject) => {
    const onLoad = (): void => resolve();
    const onError = (event: StyleEvent): void => reject(new Error(`map style failed to load: ${event.error?.message ?? 'unknown error'}`));
    map.on('style.load', onLoad);
    map.on('error', onError);
    return () => {
      map.off('style.load', onLoad);
      map.off('error', onError);
    };
  });
}
