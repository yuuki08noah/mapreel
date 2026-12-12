import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import type { Leg, LngLat, Viewport } from '../../core/types';
import { useMessages } from '../../i18n';
import type { MapScene } from '../../map/scene';
import { useEditor } from '../store';
import { Button } from '../ui';
import { forwardWheel, onSceneMove } from './mapEvents';
import { editorMessages } from './messages';
import { centerLongitude, containerPoint, coordinateAt, nearestIndicesInOrder, segmentDistanceSquared, visiblePoint } from './stageGeometry';
import { isTextEntry } from './useShortcuts';

const MOUSE_DRAG_SLOP = 4;
const TOUCH_DRAG_SLOP = 8;
/** Invisible grip around every handle: 44 px across, the size of a fingertip. */
const GRIP_RADIUS = 22;
/** A stretch of route shorter than this on screen gets no '+' handle: its grip would cover the handles at its ends. */
const MIN_INSERT_STRETCH_PIXELS = 4 * GRIP_RADIUS + 8;
/** Points of the highlighted route closer together than this on screen are drawn as one. */
const LINE_STEP_PIXELS = 1.5;
/** How far from its via point the remove button sits, centre to centre: far enough that their grips do not overlap. */
const REMOVE_OFFSET = 2 * GRIP_RADIUS + 4;

const NO_POINTS: LngLat[] = [];

export function RouteIcon({ size = 16 }: { size?: number }) {
  return (
    <svg className="ui-icon" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M6 7.5v1.5a4 4 0 0 0 4 4h4a4 4 0 0 1 4 4v1.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      <circle cx="6" cy="5" r="2.5" fill="currentColor" />
      <circle cx="12" cy="13" r="2.5" fill="currentColor" />
      <circle cx="18" cy="19.5" r="2.5" fill="currentColor" />
    </svg>
  );
}

/** What a press landed on: a via point, a '+' handle or the line itself (both add a via point to stretch `index`), or the remove button. */
type Grip = { kind: 'via'; index: number } | { kind: 'insert'; index: number } | { kind: 'remove' };

interface RouteDrag {
  pointerId: number;
  grip: Grip;
  /** The element holding the pointer capture, and the handle group it belongs to. */
  target: Element;
  handle: Element;
  /** The leg's via points when the press began: a gesture whose leg changed under it (an undo) is dropped. */
  via: LngLat[] | undefined;
  left: number;
  top: number;
  startX: number;
  startY: number;
  /** Offset from the handle's centre to where it was grabbed, so the point does not jump under the pointer. */
  grabX: number;
  grabY: number;
  slop: number;
  moved: boolean;
}

interface Projection {
  xs: Float64Array;
  ys: Float64Array;
  count: number;
  /** Screen centre of each via point and '+' handle, or null while it is hidden. */
  vias: ([number, number] | null)[];
  inserts: ([number, number] | null)[];
}

interface RouteEditingProps {
  scene: MapScene;
  viewport: Viewport;
  legIndex: number;
  leg: Leg;
  from: LngLat;
  to: LngLat;
  color: string;
}

/**
 * Route editing on the stage: the leg's route highlighted, a round handle on each via point and a '+' halfway along
 * every stretch between two of its stops and via points. Dragging the line or a '+' adds a via point there, dragging a
 * via point moves it, and tapping one offers to remove it. The film changes once per gesture, on release, so each is
 * one undo step and one routing request; until the route arrives a straight dashed line shows where it will go.
 */
export function RouteEditing({ scene, viewport, legIndex, leg, from, to, color }: RouteEditingProps) {
  const t = useMessages(editorMessages);
  const svgRef = useRef<SVGSVGElement>(null);
  const haloRef = useRef<SVGPolylineElement>(null);
  const casingRef = useRef<SVGPolylineElement>(null);
  const lineRef = useRef<SVGPolylineElement>(null);
  const pendingRef = useRef<SVGPolylineElement>(null);
  const startRef = useRef<SVGCircleElement>(null);
  const endRef = useRef<SVGCircleElement>(null);
  const hitRef = useRef<SVGPolylineElement>(null);
  const ghostRef = useRef<SVGCircleElement>(null);
  const insertsRef = useRef<SVGGElement>(null);
  const viasRef = useRef<SVGGElement>(null);
  const removeRef = useRef<SVGGElement>(null);
  const previewRef = useRef<SVGGElement>(null);
  const drag = useRef<RouteDrag | null>(null);
  /** A tap on the remove button acts on its click: the button is still under the finger then, so the click cannot
   *  fall through to the map, which would end route editing. */
  const removeTapped = useRef(false);
  const projection = useRef<Projection>({ xs: new Float64Array(0), ys: new Float64Array(0), count: 0, vias: [], inserts: [] });
  const [selected, setSelected] = useState<number | null>(null);

  const via = leg.via ?? NO_POINTS;
  const selectedVia = selected !== null && selected < via.length ? selected : null;
  const routing = leg.status === 'pending';
  const anchors = useMemo(() => [from, ...via, to], [from, via, to]);
  /** The route as drawn on the map, or the straight line through the anchors while the route is being found. */
  const path = !routing && leg.geometry.length >= 2 ? leg.geometry : anchors;
  /** Index in `path` of each anchor: the stretches between them are where a new via point goes. */
  const splits = useMemo(
    () => (path === anchors ? anchors.map((_, index) => index) : [0, ...nearestIndicesInOrder(path, via), path.length - 1]),
    [path, anchors, via],
  );

  useLayoutEffect(() => {
    const redraw = () => {
      const center = centerLongitude(scene, viewport.width, viewport.height);
      const state = projection.current;
      const count = path.length;
      if (state.xs.length < count) {
        state.xs = new Float64Array(count);
        state.ys = new Float64Array(count);
      }
      const { xs, ys } = state;
      state.count = count;
      let line = '';
      let lastX = Infinity;
      let lastY = Infinity;
      let nextSplit = 0;
      for (let index = 0; index < count; index++) {
        const [x, y] = containerPoint(scene, path[index], center);
        xs[index] = x;
        ys[index] = y;
        const anchor = index === splits[nextSplit];
        if (anchor) nextSplit++;
        if (!anchor && Math.abs(x - lastX) < LINE_STEP_PIXELS && Math.abs(y - lastY) < LINE_STEP_PIXELS) continue;
        line += `${x.toFixed(1)},${y.toFixed(1)} `;
        lastX = x;
        lastY = y;
      }
      const routedLine = path === anchors ? '' : line;
      haloRef.current?.setAttribute('points', routedLine);
      casingRef.current?.setAttribute('points', routedLine);
      lineRef.current?.setAttribute('points', routedLine);
      pendingRef.current?.setAttribute('points', path === anchors ? line : '');
      hitRef.current?.setAttribute('points', line);

      const inserts = insertsRef.current?.children;
      state.inserts.length = splits.length - 1;
      for (let stretch = 0; stretch + 1 < splits.length; stretch++) {
        const first = splits[stretch];
        const last = splits[stretch + 1];
        let length = 0;
        for (let index = first; index < last; index++) length += Math.hypot(xs[index + 1] - xs[index], ys[index + 1] - ys[index]);
        let point: [number, number] | null = null;
        if (length >= MIN_INSERT_STRETCH_PIXELS) {
          let remaining = length / 2;
          for (let index = first; index < last; index++) {
            const step = Math.hypot(xs[index + 1] - xs[index], ys[index + 1] - ys[index]);
            if (step < remaining) {
              remaining -= step;
              continue;
            }
            const along = step > 0 ? remaining / step : 0;
            point = [xs[index] + (xs[index + 1] - xs[index]) * along, ys[index] + (ys[index + 1] - ys[index]) * along];
            break;
          }
        }
        if (point && (point[0] < 0 || point[1] < 0 || point[0] > viewport.width || point[1] > viewport.height)) point = null;
        state.inserts[stretch] = point;
        place(inserts?.[stretch], point);
      }

      const handles = viasRef.current?.children;
      state.vias.length = via.length;
      for (let index = 0; index < via.length; index++) {
        const point = visiblePoint(scene, via[index], center);
        state.vias[index] = point;
        place(handles?.[index], point);
      }

      const selectedPoint = selectedVia === null ? null : state.vias[selectedVia];
      // Above its via point, or below it when that would leave the map.
      place(removeRef.current, selectedPoint && [selectedPoint[0], selectedPoint[1] + (selectedPoint[1] - REMOVE_OFFSET < GRIP_RADIUS ? REMOVE_OFFSET : -REMOVE_OFFSET)]);
      // The highlight would cover the stops' own points on the map.
      place(startRef.current, visiblePoint(scene, from, center));
      place(endRef.current, visiblePoint(scene, to, center));
    };
    redraw();
    return onSceneMove(scene, redraw);
  }, [scene, viewport, path, anchors, splits, from, to, via, selectedVia]);

  useEffect(() => {
    const svg = svgRef.current;
    return svg ? forwardWheel(svg, scene) : undefined;
  }, [scene]);

  const endDrag = () => {
    const session = drag.current;
    if (!session) return;
    drag.current = null;
    if (session.target.hasPointerCapture(session.pointerId)) session.target.releasePointerCapture(session.pointerId);
    svgRef.current?.removeAttribute('data-dragging');
    session.handle.removeAttribute('data-dragged');
    previewRef.current?.setAttribute('display', 'none');
  };

  useEffect(() => endDrag, []);

  const removeSelected = () => {
    if (selectedVia === null) return;
    setSelected(null);
    useEditor.getState().removeVia(legIndex, selectedVia);
  };

  const latest = useRef({ selectedVia, removeSelected, endDrag });
  latest.current = { selectedVia, removeSelected, endDrag };

  useEffect(() => {
    // Capture phase: Escape and Delete mean something else to the editor shortcuts (deselect, delete the selected stop).
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey || isTextEntry(event.target) || document.querySelector('dialog:modal, :popover-open')) return;
      const current = latest.current;
      if (event.key === 'Escape') {
        if (drag.current) current.endDrag();
        else if (current.selectedVia !== null) setSelected(null);
        else useEditor.getState().stopRouteEditing();
      } else if ((event.key === 'Delete' || event.key === 'Backspace') && current.selectedVia !== null && !drag.current) {
        current.removeSelected();
      } else return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, []);

  /** The stretch of route between two anchors that passes nearest a screen position. */
  const stretchAt = (x: number, y: number): number => {
    const { xs, ys, count } = projection.current;
    let nearestSegment = 0;
    let nearestDistance = Infinity;
    for (let index = 0; index + 1 < count; index++) {
      const distance = segmentDistanceSquared(x, y, xs[index], ys[index], xs[index + 1], ys[index + 1]);
      if (distance < nearestDistance) {
        nearestDistance = distance;
        nearestSegment = index;
      }
    }
    let stretch = 0;
    while (stretch + 2 < splits.length && splits[stretch + 1] <= nearestSegment) stretch++;
    return stretch;
  };

  const onPointerDown = (event: PointerEvent<SVGSVGElement>) => {
    const target = event.target instanceof Element ? event.target : null;
    const handle = target?.closest<SVGElement>('[data-grip]');
    removeTapped.current = false;
    if (!target || !handle || event.button !== 0 || !event.isPrimary || drag.current) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - bounds.left;
    const y = event.clientY - bounds.top;
    const role = handle.dataset.grip;
    const index = Number(handle.dataset.index);
    let grip: Grip;
    let center: [number, number] | null = null;
    if (role === 'via' || role === 'insert') {
      grip = { kind: role, index };
      center = (role === 'via' ? projection.current.vias : projection.current.inserts)[index] ?? null;
    } else if (role === 'line') {
      grip = { kind: 'insert', index: stretchAt(x, y) };
    } else {
      grip = { kind: 'remove' };
    }
    target.setPointerCapture(event.pointerId);
    ghostRef.current?.setAttribute('visibility', 'hidden');
    drag.current = {
      pointerId: event.pointerId,
      grip,
      target,
      handle,
      via: leg.via,
      left: bounds.left,
      top: bounds.top,
      startX: x,
      startY: y,
      grabX: center ? x - center[0] : 0,
      grabY: center ? y - center[1] : 0,
      slop: event.pointerType === 'mouse' ? MOUSE_DRAG_SLOP : TOUCH_DRAG_SLOP,
      moved: false,
    };
  };

  const onPointerMove = (event: PointerEvent<SVGSVGElement>) => {
    const session = drag.current;
    if (!session) {
      // A mouse over the line sees where a drag would take hold of it.
      const ghost = ghostRef.current;
      if (!ghost || event.pointerType !== 'mouse') return;
      const overLine = event.target instanceof Element && event.target.getAttribute('data-grip') === 'line';
      ghost.setAttribute('visibility', overLine ? 'visible' : 'hidden');
      if (!overLine) return;
      const bounds = event.currentTarget.getBoundingClientRect();
      ghost.setAttribute('cx', (event.clientX - bounds.left).toFixed(1));
      ghost.setAttribute('cy', (event.clientY - bounds.top).toFixed(1));
      return;
    }
    const preview = previewRef.current;
    if (event.pointerId !== session.pointerId || !preview) return;
    const x = event.clientX - session.left;
    const y = event.clientY - session.top;
    const { grip } = session;
    if (!session.moved) {
      if (Math.hypot(x - session.startX, y - session.startY) <= session.slop) return;
      session.moved = true;
      if (grip.kind === 'remove') return;
      svgRef.current?.setAttribute('data-dragging', '');
      session.handle.setAttribute('data-dragged', '');
      // The anchors on either side stay put during the drag, so the two guide lines are anchored once.
      // Via point `index` is anchor `index + 1`; stretch `index` runs from anchor `index` to the next.
      const center = centerLongitude(scene, viewport.width, viewport.height);
      const neighbours = [anchors[grip.index], anchors[grip.index + (grip.kind === 'via' ? 2 : 1)]];
      for (let index = 0; index < 2; index++) {
        const [anchorX, anchorY] = containerPoint(scene, neighbours[index], center);
        preview.children[index].setAttribute('x1', anchorX.toFixed(1));
        preview.children[index].setAttribute('y1', anchorY.toFixed(1));
      }
      preview.removeAttribute('display');
    }
    if (grip.kind === 'remove') return;
    const pointX = (x - session.grabX).toFixed(1);
    const pointY = (y - session.grabY).toFixed(1);
    for (let index = 0; index < 2; index++) {
      preview.children[index].setAttribute('x2', pointX);
      preview.children[index].setAttribute('y2', pointY);
    }
    preview.children[2].setAttribute('cx', pointX);
    preview.children[2].setAttribute('cy', pointY);
  };

  const onPointerUp = (event: PointerEvent<SVGSVGElement>) => {
    const session = drag.current;
    if (!session || event.pointerId !== session.pointerId) return;
    endDrag();
    const state = useEditor.getState();
    if (state.film?.legs[legIndex]?.via !== session.via) return;
    const { grip } = session;
    if (grip.kind === 'remove') {
      removeTapped.current = !session.moved;
      return;
    }
    if (!session.moved) {
      setSelected(grip.kind === 'via' && grip.index !== selectedVia ? grip.index : null);
      return;
    }
    const lngLat = coordinateAt(scene, event.clientX - session.left - session.grabX, event.clientY - session.top - session.grabY);
    if (!lngLat) return;
    setSelected(null);
    if (grip.kind === 'via') state.moveVia(legIndex, grip.index, lngLat);
    else state.addVia(legIndex, grip.index, lngLat);
  };

  const status = routing ? t.findingRoute : selectedVia !== null ? t.viaSelectedHint : via.length > 0 ? t.viaCount(via.length) : t.routeEditHint;

  return (
    <>
      <svg
        ref={svgRef}
        className="stage__tools route-edit"
        style={{ '--route-color': color } as CSSProperties}
        aria-hidden="true"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={endDrag}
        onClick={() => {
          if (!removeTapped.current) return;
          removeTapped.current = false;
          removeSelected();
        }}
        onPointerLeave={() => ghostRef.current?.setAttribute('visibility', 'hidden')}
      >
        <polyline ref={haloRef} className="route-edit__halo" />
        <polyline ref={casingRef} className="route-edit__casing" />
        <polyline ref={lineRef} className="route-edit__line" />
        <polyline ref={pendingRef} className="route-edit__pending" />
        <circle ref={startRef} className="route-edit__stop" r={6} display="none" />
        <circle ref={endRef} className="route-edit__stop" r={6} display="none" />
        <polyline ref={hitRef} className="route-edit__hit" data-grip="line" />
        <circle ref={ghostRef} className="route-edit__ghost" r={6} visibility="hidden" />
        <g ref={insertsRef}>
          {splits.slice(1).map((_, stretch) => (
            <g key={stretch} className="route-edit__insert" data-grip="insert" data-index={stretch} display="none">
              <circle className="route-edit__grip" r={GRIP_RADIUS} />
              <circle className="route-edit__insert-dot" r={9} />
              <path className="route-edit__glyph" d="M-4.5 0h9M0-4.5v9" />
            </g>
          ))}
        </g>
        <g ref={viasRef}>
          {via.map((_, index) => (
            <g key={index} className="route-edit__via" data-grip="via" data-index={index} data-selected={index === selectedVia || undefined} display="none">
              <circle className="route-edit__grip" r={GRIP_RADIUS} />
              <circle className="route-edit__via-dot" r={index === selectedVia ? 9 : 7} />
            </g>
          ))}
        </g>
        <g ref={removeRef} className="route-edit__remove" data-grip="remove" display="none">
          <circle className="route-edit__grip" r={GRIP_RADIUS} />
          <circle className="route-edit__remove-dot" r={13} />
          <path className="route-edit__glyph" d="M-4 -4l8 8M4 -4l-8 8" />
        </g>
        <g ref={previewRef} className="route-edit__preview" display="none">
          <line />
          <line />
          <circle r={8} />
        </g>
      </svg>
      <div className="route-edit-bar" role="toolbar" aria-label={t.routeEditToolbar}>
        <span className="route-edit-bar__status" role="status">
          {routing ? <span className="spinner" aria-hidden="true" /> : null}
          <span className="route-edit-bar__text">{status}</span>
        </span>
        {selectedVia !== null ? (
          <Button icon="trash" title={t.removeViaTitle} onClick={removeSelected}>
            {t.removeVia}
          </Button>
        ) : via.length > 0 ? (
          <Button title={t.resetRouteTitle} onClick={() => useEditor.getState().resetRoute(legIndex)}>
            {t.resetRoute}
          </Button>
        ) : null}
        <Button variant="primary" title={t.routeEditDoneTitle} onClick={() => useEditor.getState().stopRouteEditing()}>
          {t.done}
        </Button>
      </div>
    </>
  );
}

/** Moves a handle group to a screen position, or hides it. */
function place(handle: Element | null | undefined, point: readonly [number, number] | null): void {
  if (!handle) return;
  if (!point) {
    handle.setAttribute('display', 'none');
    return;
  }
  handle.removeAttribute('display');
  handle.setAttribute('transform', `translate(${point[0].toFixed(1)} ${point[1].toFixed(1)})`);
}
