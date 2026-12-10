import type * as exporterExports from '../../render/exporter';

export type ExporterModule = typeof exporterExports;

let pendingExporter: Promise<ExporterModule> | null = null;

/** The exporter pulls in the encoder and muxer, so it is fetched only once the export tab or dialog needs it. */
export function loadExporter(): Promise<ExporterModule> {
  if (!pendingExporter) {
    pendingExporter = import('../../render/exporter');
    // A failed chunk fetch must not stay cached, or retrying could never succeed.
    pendingExporter.catch(() => {
      pendingExporter = null;
    });
  }
  return pendingExporter;
}
