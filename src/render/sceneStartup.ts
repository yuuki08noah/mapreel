import type { MapScene, SceneOptions } from '../map/scene';

/** The part of MapScene the renderer drives; the only seam, so the pipeline can be exercised without MapLibre. */
export type RenderScene = Pick<MapScene, 'setFilm' | 'applyFrame' | 'renderedIdle' | 'getCanvas' | 'destroy'>;

/**
 * Builds the export's scene. The factory owns everything it starts until its promise resolves: when
 * `options.signal` aborts first it tears its own work down and rejects.
 */
export type SceneFactory = (options: SceneOptions & { signal: AbortSignal }) => Promise<RenderScene>;

function destroyQuietly(scene: RenderScene): void {
  try {
    scene.destroy();
  } catch (error) {
    console.warn('A map scene that arrived after its export ended could not be torn down.', error);
  }
}

/**
 * Starts the scene and settles as soon as `signal` aborts, without waiting for a startup that may never finish.
 * A scene the factory still delivers after that has no owner left, so it is destroyed here.
 */
export function startScene(createScene: SceneFactory, options: SceneOptions, signal: AbortSignal): Promise<RenderScene> {
  return new Promise<RenderScene>((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const startup = new AbortController();
    let abandoned = false;
    const onAbort = () => {
      abandoned = true;
      startup.abort(signal.reason);
      reject(signal.reason);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    // Wrapped so a factory that throws synchronously is reported like one that rejects.
    Promise.resolve()
      .then(() => createScene({ ...options, signal: startup.signal }))
      .then(
        (scene) => {
          signal.removeEventListener('abort', onAbort);
          if (abandoned) destroyQuietly(scene);
          else resolve(scene);
        },
        (error: unknown) => {
          signal.removeEventListener('abort', onAbort);
          if (!abandoned) reject(error);
        },
      );
  });
}

/** For a scene promise whose export failed elsewhere while it may still be starting or already be up. */
export function destroyWhenStarted(scene: Promise<RenderScene>): void {
  scene.then(destroyQuietly, () => undefined);
}
