import type { MapScene } from '../../map/scene';

interface MoveEvents {
  on(type: 'move', listener: () => void): unknown;
  off(type: 'move', listener: () => void): unknown;
}

/** Calls `listener` whenever the scene's camera moves; returns the unsubscribe.
 *  `MapScene.map` is deliberately untyped, so the two MapLibre calls used here are checked by shape. */
export function onSceneMove(scene: MapScene, listener: () => void): () => void {
  const map = scene.map as Partial<MoveEvents> | null;
  if (!map || typeof map.on !== 'function' || typeof map.off !== 'function') return () => undefined;
  map.on('move', listener);
  return () => void map.off?.('move', listener);
}

/** The stage tools lie on top of the map and would swallow the wheel; handing it on keeps zooming alive under them. */
export function forwardWheel(element: Element, scene: MapScene): () => void {
  const onWheel = (event: Event) => {
    event.preventDefault();
    scene.getCanvas().dispatchEvent(new WheelEvent('wheel', event as WheelEvent));
  };
  element.addEventListener('wheel', onWheel, { passive: false });
  return () => element.removeEventListener('wheel', onWheel);
}
