// What could make the browser lose stored films, and what the app can do about it up front.
import { useSyncExternalStore } from 'react';
import { useEditor } from '../store';
import { detectInAppBrowser, type InAppBrowser } from './inAppBrowser';

/** `in-app`: a webview that may drop its storage when closed. `ephemeral`: storage that looks like a private window's. */
export type StorageRisk = { kind: 'in-app'; browser: InAppBrowser } | { kind: 'ephemeral' } | null;

/** Private windows report a small fixed quota where a normal profile reports a share of the disk. */
const EPHEMERAL_QUOTA_BYTES = 150 * 1024 * 1024;
const PROBE_DATABASE = 'mapreel-probe';
const DISMISSED_KEY = 'mapreel:backupHintDismissed';

const inAppBrowser =
  typeof navigator === 'undefined' ? null : detectInAppBrowser(navigator.userAgent, (navigator as Navigator & { standalone?: boolean }).standalone === true);

let risk: StorageRisk = inAppBrowser ? { kind: 'in-app', browser: inAppBrowser } : null;
let probeStarted = inAppBrowser !== null;
const listeners = new Set<() => void>();

function canOpenIndexedDb(): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const request = indexedDB.open(PROBE_DATABASE);
      request.onerror = () => resolve(false);
      request.onblocked = () => resolve(true);
      request.onsuccess = () => {
        request.result.close();
        indexedDB.deleteDatabase(PROBE_DATABASE);
        resolve(true);
      };
    } catch {
      resolve(false);
    }
  });
}

async function looksEphemeral(): Promise<boolean> {
  if (!(await canOpenIndexedDb())) return true;
  // Chromium sizes a private window's quota from memory, so only WebKit's figure tells the two apart.
  const isWebKit = /AppleWebKit/.test(navigator.userAgent) && !/Chrome|Chromium|Android/.test(navigator.userAgent);
  if (!isWebKit || !navigator.storage?.estimate) return false;
  try {
    const { quota } = await navigator.storage.estimate();
    return quota !== undefined && quota < EPHEMERAL_QUOTA_BYTES;
  } catch {
    return false;
  }
}

function wasDismissed(): boolean {
  try {
    return window.sessionStorage.getItem(DISMISSED_KEY) !== null;
  } catch {
    return false;
  }
}

function setRisk(next: StorageRisk): void {
  risk = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (!probeStarted) {
    probeStarted = true;
    if (!wasDismissed()) void looksEphemeral().then((ephemeral) => ephemeral && setRisk({ kind: 'ephemeral' }));
  }
  return () => {
    listeners.delete(listener);
  };
}

const currentRisk = (): StorageRisk => risk;

/** The reason to warn about losing work in this browser, or null. The in-app answer is immediate; the storage probe follows. */
export function useStorageRisk(): StorageRisk {
  return useSyncExternalStore(subscribe, currentRisk);
}

/** Hides the private-window hint for the rest of the tab's life. The in-app warning cannot be dismissed. */
export function dismissStorageHint(): void {
  if (risk?.kind !== 'ephemeral') return;
  try {
    window.sessionStorage.setItem(DISMISSED_KEY, '1');
  } catch {
    // The hint then comes back after a reload, which is harmless.
  }
  setRisk(null);
}

/** Once per page load, from the moment a film first gains a stop: asks the browser not to evict stored films when
 *  the device runs low on space. Browsers answer from their own heuristics; Firefox asks the user. */
export function keepStorageOnceThereIsWork(): void {
  const unsubscribe = useEditor.subscribe((state, previous) => {
    if (!state.film || state.film.id !== previous.film?.id || state.film.stops.length <= previous.film.stops.length) return;
    unsubscribe();
    const storage = navigator.storage;
    if (!storage?.persisted || !storage.persist) return;
    storage
      .persisted()
      .then((persisted) => persisted || storage.persist())
      .catch(() => false);
  });
}
