// Page side of public/sw.js: registers the worker, feeds its offline cache, and reports when a newer build is ready.
import { useSyncExternalStore } from 'react';

const UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000;
/** Leaves the first seconds after load to the page itself before the worker starts filling its cache. */
const WARM_DELAY_MS = 3000;

let registration: ServiceWorkerRegistration | null = null;
let updateReady = false;
let reloadOnTakeover = false;
const listeners = new Set<() => void>();

function announceUpdate(): void {
  if (updateReady) return;
  updateReady = true;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const isUpdateReady = (): boolean => updateReady;

/** True once a newer build is stored and reloading would switch to it. */
export function useUpdateReady(): boolean {
  return useSyncExternalStore(subscribe, isUpdateReady);
}

/** Reloads into the newer build, letting a waiting worker take over first. */
export function applyUpdate(): void {
  const waiting = registration?.waiting;
  if (!waiting) {
    window.location.reload();
    return;
  }
  reloadOnTakeover = true;
  waiting.postMessage({ type: 'activate' });
}

function watchInstalling(worker: ServiceWorker | null): void {
  if (!worker) return;
  worker.addEventListener('statechange', () => {
    // Without a controller this is the very first install, not an update.
    if (worker.state === 'installed' && navigator.serviceWorker.controller) announceUpdate();
  });
}

/** Tells the worker what this page loaded; it caches that and every other file of the build for offline use. */
function warmCaches(): void {
  void navigator.serviceWorker.ready.then((ready) => {
    ready.active?.postMessage({ type: 'warm', urls: performance.getEntriesByType('resource').map((entry) => entry.name) });
  });
}

export function registerServiceWorker(): void {
  if (!('serviceWorker' in navigator)) return;
  const container = navigator.serviceWorker;
  // Listening from the start: the worker may report a newer app shell while this page is still loading the old one.
  container.addEventListener('message', (event) => {
    if ((event.data as { type?: unknown } | null)?.type === 'shell-updated') announceUpdate();
  });
  container.addEventListener('controllerchange', () => {
    if (reloadOnTakeover) window.location.reload();
  });

  const register = () => {
    // The worker sits one level above ./app/ so that its scope also covers the landing page.
    container.register(new URL('../sw.js', window.location.href)).then(
      (registered) => {
        registration = registered;
        if (registered.waiting && container.controller) announceUpdate();
        watchInstalling(registered.installing);
        registered.addEventListener('updatefound', () => watchInstalling(registered.installing));
        window.setTimeout(warmCaches, WARM_DELAY_MS);
      },
      (error: unknown) => console.warn('Service worker registration failed', error),
    );
  };
  if (document.readyState === 'complete') register();
  else window.addEventListener('load', register, { once: true });

  // An installed app can stay open for days without a navigation that would notice a deploy.
  let lastCheck = Date.now();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || Date.now() - lastCheck < UPDATE_CHECK_INTERVAL_MS) return;
    lastCheck = Date.now();
    container.controller?.postMessage({ type: 'check' });
    registration?.update().catch(() => undefined);
  });
}
