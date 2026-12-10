const PERSISTENCE_ASKED_KEY = 'mapreel:persistence-asked';

export interface StorageUsage {
  usedBytes: number;
  freeBytes: number;
}

/** How much this site stores in the browser (films, photos, audio, cached map data) and how much room is left.
 *  Null where the browser does not say. */
export async function readStorageUsage(): Promise<StorageUsage | null> {
  if (!navigator.storage?.estimate) return null;
  try {
    const { usage, quota } = await navigator.storage.estimate();
    if (usage === undefined || quota === undefined) return null;
    return { usedBytes: usage, freeBytes: Math.max(0, quota - usage) };
  } catch {
    return null;
  }
}

/** Asks the browser, a single time, not to evict stored films when the device runs low on space. Call it once there
 *  is a film worth keeping: Firefox answers with a permission prompt. */
export function requestPersistentStorage(): void {
  if (!navigator.storage?.persist) return;
  try {
    if (localStorage.getItem(PERSISTENCE_ASKED_KEY) !== null) return;
    localStorage.setItem(PERSISTENCE_ASKED_KEY, '1');
  } catch {
    // Storage is blocked altogether: there is nothing to protect.
    return;
  }
  navigator.storage.persist().catch(() => undefined);
}
