import { useEffect, useLayoutEffect, useRef, type PointerEvent } from 'react';
import type { LngLat, Stop, Viewport } from '../../core/types';
import type { MapScene } from '../../map/scene';
import { forwardWheel, onSceneMove } from './mapEvents';
import { centerLongitude, containerPoint, coordinateAt, visiblePoint } from './stageGeometry';

const MOUSE_DRAG_SLOP = 4;
const TOUCH_DRAG_SLOP = 8;
const HANDLE_RADIUS = 13;

interface StopDrag {
  pointerId: number;
  handle: SVGCircleElement;
  index: number;
  left: number;
  top: number;
  startX: number;
  startY: number;
  /** Offset from the stop's centre to where it was grabbed, so the stop does not jump under the pointer. */
  grabX: number;
  grabY: number;
  slop: number;
  moved: boolean;
  cancelOnEscape: (event: KeyboardEvent) => void;
}

interface StopHandlesProps {
  scene: MapScene;
  viewport: Viewport;
  /** CSS scale of the stage: frame pixels per scene container pixel. */
  scale: number;
  stops: Stop[];
  onSelect: (index: number) => void;
  onMove: (index: number, lngLat: LngLat) => void;
}

/** Invisible grips over the stop points of the editable map: press one to select the stop, drag it to move the stop.
 *  The film changes once, on release, so a drag is one undo step and one routing request. */
export function StopHandles({ scene, viewport, scale, stops, onSelect, onMove }: StopHandlesProps) {
  const svgRef = useRef<SVGSVGElement>(null);
  const handlesRef = useRef<SVGGElement>(null);
  const previewRef = useRef<SVGGElement>(null);
  const drag = useRef<StopDrag | null>(null);

  useLayoutEffect(() => {
    const place = () => {
      const handles = handlesRef.current?.children;
      if (!handles) return;
      const center = centerLongitude(scene, viewport.width, viewport.height);
      for (let index = 0; index < stops.length; index++) {
        const handle = handles[index];
        const point = visiblePoint(scene, stops[index].lngLat, center);
        if (!point) {
          handle.setAttribute('display', 'none');
          continue;
        }
        handle.removeAttribute('display');
        handle.setAttribute('cx', (point[0] * scale).toFixed(1));
        handle.setAttribute('cy', (point[1] * scale).toFixed(1));
      }
    };
    place();
    return onSceneMove(scene, place);
  }, [scene, viewport, scale, stops]);

  useEffect(() => {
    const svg = svgRef.current;
    return svg ? forwardWheel(svg, scene) : undefined;
  }, [scene]);

  const endDrag = () => {
    const session = drag.current;
    if (!session) return;
    drag.current = null;
    window.removeEventListener('keydown', session.cancelOnEscape, true);
    if (session.handle.hasPointerCapture(session.pointerId)) session.handle.releasePointerCapture(session.pointerId);
    svgRef.current?.removeAttribute('data-dragging');
    previewRef.current?.setAttribute('display', 'none');
  };

  useEffect(() => endDrag, []);

  const onPointerDown = (event: PointerEvent<SVGSVGElement>) => {
    const handle = event.target instanceof SVGCircleElement ? event.target : null;
    const index = Number(handle?.dataset.index);
    if (!handle || !Number.isInteger(index) || event.button !== 0 || drag.current) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - bounds.left;
    const y = event.clientY - bounds.top;
    handle.setPointerCapture(event.pointerId);
    const session: StopDrag = {
      pointerId: event.pointerId,
      handle,
      index,
      left: bounds.left,
      top: bounds.top,
      startX: x,
      startY: y,
      grabX: x - Number(handle.getAttribute('cx')),
      grabY: y - Number(handle.getAttribute('cy')),
      slop: event.pointerType === 'mouse' ? MOUSE_DRAG_SLOP : TOUCH_DRAG_SLOP,
      moved: false,
      // Held on the session so the exact listener is removed whatever re-rendered meanwhile.
      cancelOnEscape: (keyEvent) => {
        if (keyEvent.key !== 'Escape') return;
        keyEvent.stopPropagation();
        endDrag();
      },
    };
    drag.current = session;
    window.addEventListener('keydown', session.cancelOnEscape, true);
  };

  const onPointerMove = (event: PointerEvent<SVGSVGElement>) => {
    const session = drag.current;
    const preview = previewRef.current;
    if (!session || !preview || event.pointerId !== session.pointerId) return;
    const x = event.clientX - session.left;
    const y = event.clientY - session.top;
    if (!session.moved) {
      if (Math.hypot(x - session.startX, y - session.startY) <= session.slop) return;
      session.moved = true;
      svgRef.current?.setAttribute('data-dragging', '');
      preview.removeAttribute('display');
      // The neighbours stay put during the drag, so the two guide lines are anchored once.
      const center = centerLongitude(scene, viewport.width, viewport.height);
      for (const [line, neighbour] of [
        [preview.children[0], stops[session.index - 1]],
        [preview.children[1], stops[session.index + 1]],
      ] as const) {
        const anchor = neighbour ? containerPoint(scene, neighbour.lngLat, center) : null;
        if (!anchor) {
          line.setAttribute('display', 'none');
          continue;
        }
        line.removeAttribute('display');
        line.setAttribute('x1', (anchor[0] * scale).toFixed(1));
        line.setAttribute('y1', (anchor[1] * scale).toFixed(1));
      }
    }
    const centerX = (x - session.grabX).toFixed(1);
    const centerY = (y - session.grabY).toFixed(1);
    for (let index = 0; index < 2; index++) {
      preview.children[index].setAttribute('x2', centerX);
      preview.children[index].setAttribute('y2', centerY);
    }
    preview.children[2].setAttribute('cx', centerX);
    preview.children[2].setAttribute('cy', centerY);
  };

  const onPointerUp = (event: PointerEvent<SVGSVGElement>) => {
    const session = drag.current;
    if (!session || event.pointerId !== session.pointerId) return;
    endDrag();
    if (!session.moved) {
      onSelect(session.index);
      return;
    }
    const lngLat = coordinateAt(scene, (event.clientX - session.left - session.grabX) / scale, (event.clientY - session.top - session.grabY) / scale);
    if (lngLat) onMove(session.index, lngLat);
  };

  return (
    <svg ref={svgRef} className="stage__tools stop-handles" aria-hidden="true" onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={endDrag}>
      <g ref={handlesRef}>
        {stops.map((stop, index) => (
          <circle key={stop.id} className="stop-handles__grip" r={HANDLE_RADIUS} data-index={index} display="none" />
        ))}
      </g>
      <g ref={previewRef} className="stop-handles__preview" display="none">
        <line />
        <line />
        <circle r={8} />
      </g>
    </svg>
  );
}
