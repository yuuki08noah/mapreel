// Browser probes behind the pure storage plan: can this browser stream an export into a user-picked file?
import { messagesFor } from '../i18n';
import { planExportStorage, type ExportStoragePlan } from './exportPlan';
import { EXPORT_FILE_MESSAGES } from './messages';

interface SaveFilePickerOptions {
  suggestedName?: string;
  types?: { description?: string; accept: Record<string, string[]> }[];
}

/** File System Access API; Chromium desktop only, and absent from TypeScript's DOM library. */
interface SaveFilePickerHost {
  showSaveFilePicker?: (options?: SaveFilePickerOptions) => Promise<FileSystemFileHandle>;
}

/** `navigator.deviceMemory`: Chromium only, and absent from TypeScript's DOM library. */
function reportedDeviceMemory(): number | undefined {
  return 'deviceMemory' in navigator && typeof navigator.deviceMemory === 'number' ? navigator.deviceMemory : undefined;
}

/** Where an export of this size should go in this browser. */
export function storagePlanFor(estimatedBytes: number): ExportStoragePlan {
  const canStreamToDisk = 'showSaveFilePicker' in window && typeof window.showSaveFilePicker === 'function';
  return planExportStorage(estimatedBytes, canStreamToDisk, reportedDeviceMemory());
}

/** The verdict on assembling an export of this size in RAM, whatever else the browser could do. */
export function inMemoryPlanFor(estimatedBytes: number): ExportStoragePlan {
  return planExportStorage(estimatedBytes, false, reportedDeviceMemory());
}

/**
 * Asks where to save the MP4. Browsers only allow this inside the click that starts the export.
 * Resolves null when the user closes the dialog, or when the browser has no save picker.
 */
export async function pickExportFile(suggestedName: string): Promise<FileSystemFileHandle | null> {
  const host = window as SaveFilePickerHost;
  if (typeof host.showSaveFilePicker !== 'function') return null;
  try {
    const description = messagesFor(EXPORT_FILE_MESSAGES).mp4Description;
    return await host.showSaveFilePicker({ suggestedName, types: [{ description, accept: { 'video/mp4': ['.mp4'] } }] });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return null;
    throw error;
  }
}
