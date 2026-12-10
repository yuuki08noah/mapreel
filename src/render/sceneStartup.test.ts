import { describe, expect, it, vi, type Mock } from 'vitest';
import type { SceneOptions } from '../map/scene';
import { destroyWhenStarted, startScene, type RenderScene, type SceneFactory } from './sceneStartup';

const OPTIONS = { interactive: false } as SceneOptions;

/** `destroyed` settles when the scene is torn down, so tests await the teardown itself instead of guessing a delay. */
function fakeScene(): { scene: RenderScene; destroy: Mock; destroyed: Promise<void> } {
  let markDestroyed!: () => void;
  const destroyed = new Promise<void>((resolve) => {
    markDestroyed = resolve;
  });
  const destroy = vi.fn(() => markDestroyed());
  const scene = { setFilm: vi.fn(), applyFrame: vi.fn(), renderedIdle: vi.fn(), getCanvas: vi.fn(), destroy } as unknown as RenderScene;
  return { scene, destroy, destroyed };
}

/** A factory whose startup the test finishes by hand; `called` settles with the signal it was given. */
function deferredFactory() {
  let deliver!: (scene: RenderScene) => void;
  let fail!: (error: unknown) => void;
  let markCalled!: (signal: AbortSignal) => void;
  const called = new Promise<AbortSignal>((resolve) => {
    markCalled = resolve;
  });
  const factory: SceneFactory = (options) => {
    markCalled(options.signal);
    return new Promise<RenderScene>((resolve, reject) => {
      deliver = resolve;
      fail = reject;
    });
  };
  return { factory, called, deliver: (scene: RenderScene) => deliver(scene), fail: (error: unknown) => fail(error) };
}

describe('startScene', () => {
  it('hands over the scene the factory builds', async () => {
    const { scene, destroy } = fakeScene();
    await expect(startScene(async () => scene, OPTIONS, new AbortController().signal)).resolves.toBe(scene);
    expect(destroy).not.toHaveBeenCalled();
  });

  it('rejects at once on cancel, tells the factory, and destroys a scene that still arrives', async () => {
    const startup = deferredFactory();
    const controller = new AbortController();
    const started = startScene(startup.factory, OPTIONS, controller.signal);
    const factorySignal = await startup.called;

    const reason = new DOMException('cancelled', 'AbortError');
    controller.abort(reason);
    await expect(started).rejects.toBe(reason);
    expect(factorySignal.aborted).toBe(true);

    const late = fakeScene();
    startup.deliver(late.scene);
    await late.destroyed;
    expect(late.destroy).toHaveBeenCalledTimes(1);
  });

  it('does not start a scene for an export that is already cancelled', async () => {
    const factory = vi.fn<SceneFactory>();
    const controller = new AbortController();
    controller.abort(new Error('cancelled'));
    await expect(startScene(factory, OPTIONS, controller.signal)).rejects.toThrow('cancelled');
    expect(factory).not.toHaveBeenCalled();
  });

  it('passes on a startup failure, including a synchronous throw', async () => {
    const startup = deferredFactory();
    const started = startScene(startup.factory, OPTIONS, new AbortController().signal);
    await startup.called;
    startup.fail(new Error('style refused'));
    await expect(started).rejects.toThrow('style refused');

    const throwing: SceneFactory = () => {
      throw new Error('no WebGL');
    };
    await expect(startScene(throwing, OPTIONS, new AbortController().signal)).rejects.toThrow('no WebGL');
  });
});

describe('destroyWhenStarted', () => {
  it('destroys a scene that is already up and ignores a startup that failed', async () => {
    const running = fakeScene();
    destroyWhenStarted(Promise.resolve(running.scene));
    destroyWhenStarted(Promise.reject(new Error('never started')));
    await running.destroyed;
    expect(running.destroy).toHaveBeenCalledTimes(1);
  });
});
