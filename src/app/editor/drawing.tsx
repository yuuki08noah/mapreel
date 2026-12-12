import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import type { Film, LngLat, Viewport } from '../../core/types';
import { useMessages } from '../../i18n';
import type { MapScene } from '../../map/scene';
import { useEditor } from '../store';
import { Button } from '../ui';
import { forwardWheel, onSceneMove } from './mapEvents';
import { editorMessages } from './messages';
import { centerLongitude, containerPoint, coordinateAt, pathBetween, simplifyStroke, smoothStroke } from './stageGeometry';
import { isKeyboardFocusedControl, isTextEntry } from './useShortcuts';

/** Pixels the pointer may wander between press and release and still count as a click. */
const MOUSE_CLICK_SLOP = 4;
const TOUCH_CLICK_SLOP = 10;
/** Freehand strokes are sampled this far apart, then straightened by the simplifier. */
const STROKE_SAMPLE_PIXELS = 6;
const STROKE_TOLERANCE_PIXELS = 1.5;
const STROKE_SMOOTHING_PASSES = 2;
const DOUBLE_CLICK_MS = 350;
const DOUBLE_CLICK_PIXELS = 14;

const NO_POINTS: LngLat[] = [];
const NO_MARKS: number[] = [];

export function PenIcon({ size = 16 }: { size?: number }) {
  return (
    <svg className="ui-icon" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M3 17.2V21h3.8L17.8 9.9l-3.7-3.7zM20.7 7a1 1 0 0 0 0-1.4l-2.3-2.3a1 1 0 0 0-1.4 0l-1.8 1.8 3.7 3.7z" fill="currentColor" />
    </svg>
  );
}

export interface LegDrawing {
  /** The path so far, without the leg's two stops: dense enough to become the leg's geometry as it is. */
  points: LngLat[];
  /** `points.length` after each click or stroke: where the dots sit and where one undo cuts back to. */
  marks: number[];
  /** True while pointer input moves the map instead of drawing. */
  panning: boolean;
  add(points: LngLat[]): void;
  undo(): void;
  togglePanning(): void;
  finish(): void;
  cancel(): void;
}

interface DrawingState {
  legId: string | null;
  points: LngLat[];
  marks: number[];
  panning: boolean;
}

/** State of drawing mode for one leg, or null outside it. Starts empty whenever another leg is drawn. */
export function useLegDrawing(scene: MapScene | null, film: Film | null, legIndex: number, viewport: Viewport): LegDrawing | null {
  const legId = film?.legs[legIndex]?.id ?? null;
  const [stored, setStored] = useState<DrawingState>({ legId, points: NO_POINTS, marks: NO_MARKS, panning: false });
  let state = stored;
  if (stored.legId !== legId) {
    state = { legId, points: NO_POINTS, marks: NO_MARKS, panning: false };
    setStored(state);
  }

  const drawing: LegDrawing | null =
    legId === null || !film
      ? null
      : {
          points: state.points,
          marks: state.marks,
          panning: state.panning,
          add(added) {
            setStored((current) => {
              const points = current.points.concat(added);
              return { ...current, points, marks: current.marks.concat(points.length) };
            });
          },
          undo() {
            setStored((current) => {
              if (current.marks.length === 0) return current;
              const marks = current.marks.slice(0, -1);
              return { ...current, marks, points: current.points.slice(0, marks.length > 0 ? marks[marks.length - 1] : 0) };
            });
          },
          togglePanning() {
            setStored((current) => ({ ...current, panning: !current.panning }));
          },
          finish() {
            const destination = film.stops[legIndex + 1];
            if (!scene || !destination || state.points.length === 0) return;
            const path = state.points.slice();
            pathBetween(scene, path[path.length - 1], destination.lngLat, centerLongitude(scene, viewport.width, viewport.height), path);
            useEditor.getState().drawLeg(legIndex, path);
          },
          cancel() {
            useEditor.getState().cancelDrawing();
          },
        };

  const latest = useRef(drawing);
  latest.current = drawing;
  const active = drawing !== null;

  useEffect(() => {
    if (!active) return;
    // Capture phase: these keys mean something else to the editor shortcuts (undo, delete the selected stop, play).
    const onKeyDown = (event: KeyboardEvent) => {
      const current = latest.current;
      if (!current || event.isComposing || isTextEntry(event.target) || document.querySelector('dialog:modal, :popover-open')) return;
      const modifier = event.metaKey || event.ctrlKey;
      if (modifier && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'z') current.undo();
      else if (modifier || event.altKey) return;
      else if (event.key === 'Escape') current.cancel();
      else if (event.key === 'Backspace' || event.key === 'Delete') current.undo();
      else if (event.key === 'Enter' || event.key === ' ') {
        if (isKeyboardFocusedControl(event.target)) return;
        // Space is swallowed too: starting playback would throw the drawing away.
        if (event.key === 'Enter') current.finish();
      } else return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [active]);

  return drawing;
}

interface Press {
  pointerId: number;
  left: number;
  top: number;
  startX: number;
  startY: number;
  slop: number;
  /** Flat [x, y, ...] samples in frame pixels once the press has turned into a freehand stroke. */
  stroke: number[] | null;
  strokeText: string;
}

interface DrawingLayerProps {
  scene: MapScene;
  viewport: Viewport;
  /** CSS scale of the stage: frame pixels per scene container pixel. */
  scale: number;
  from: LngLat;
  to: LngLat;
  color: string;
  drawing: LegDrawing;
}

/** Pointer surface and live preview of a hand-drawn leg. Everything that follows the pointer or the camera is written
 *  straight to the SVG, so neither a freehand stroke nor a map move renders React. */
export function DrawingLayer({ scene, viewport, scale, from, to, color, drawing }: DrawingLayerProps) {
  const t = useMessages(editorMessages);
  const svgRef = useRef<SVGSVGElement>(null);
  const casingRef = useRef<SVGPolylineElement>(null);
  const lineRef = useRef<SVGPolylineElement>(null);
  const dotsRef = useRef<SVGPathElement>(null);
  const closingRef = useRef<SVGLineElement>(null);
  const rubberRef = useRef<SVGLineElement>(null);
  const strokeRef = useRef<SVGPolylineElement>(null);
  const startRef = useRef<SVGGElement>(null);
  const endRef = useRef<SVGGElement>(null);
  const press = useRef<Press | null>(null);
  const lastClick = useRef({ time: 0, x: 0, y: 0 });
  const tip = useRef({ x: 0, y: 0 });
  const { points, marks } = drawing;

  useLayoutEffect(() => {
    const redraw = () => {
      const center = centerLongitude(scene, viewport.width, viewport.height);
      const start = containerPoint(scene, from, center);
      const end = containerPoint(scene, to, center);
      let x = start[0] * scale;
      let y = start[1] * scale;
      let line = `${x.toFixed(1)},${y.toFixed(1)}`;
      let dots = '';
      let nextMark = 0;
      for (let index = 0; index < points.length; index++) {
        const point = containerPoint(scene, points[index], center);
        x = point[0] * scale;
        y = point[1] * scale;
        line += ` ${x.toFixed(1)},${y.toFixed(1)}`;
        if (index === marks[nextMark] - 1) {
          dots += `M${x.toFixed(1)},${y.toFixed(1)}h0`;
          nextMark++;
        }
      }
      tip.current.x = x;
      tip.current.y = y;
      casingRef.current?.setAttribute('points', line);
      lineRef.current?.setAttribute('points', line);
      dotsRef.current?.setAttribute('d', dots);
      const closing = closingRef.current;
      if (closing) {
        closing.setAttribute('x1', x.toFixed(1));
        closing.setAttribute('y1', y.toFixed(1));
        closing.setAttribute('x2', (end[0] * scale).toFixed(1));
        closing.setAttribute('y2', (end[1] * scale).toFixed(1));
      }
      startRef.current?.setAttribute('transform', `translate(${(start[0] * scale).toFixed(1)} ${(start[1] * scale).toFixed(1)})`);
      endRef.current?.setAttribute('transform', `translate(${(end[0] * scale).toFixed(1)} ${(end[1] * scale).toFixed(1)})`);
      rubberRef.current?.setAttribute('visibility', 'hidden');
    };
    redraw();
    return onSceneMove(scene, redraw);
  }, [scene, viewport, scale, from, to, points, marks]);

  useEffect(() => {
    const svg = svgRef.current;
    return svg ? forwardWheel(svg, scene) : undefined;
  }, [scene]);

  /** Extends `added` from `previous` to a frame position; returns the coordinate reached, or `previous` where there is no map. */
  const extend = (added: LngLat[], previous: LngLat, x: number, y: number, center: number): LngLat => {
    const target = coordinateAt(scene, x / scale, y / scale);
    if (!target) return previous;
    pathBetween(scene, previous, target, center, added);
    added.push(target);
    return target;
  };

  const addPath = (positions: number[]) => {
    const center = centerLongitude(scene, viewport.width, viewport.height);
    const added: LngLat[] = [];
    let previous = points.length > 0 ? points[points.length - 1] : from;
    for (let index = 0; index < positions.length; index += 2) previous = extend(added, previous, positions[index], positions[index + 1], center);
    if (added.length > 0) drawing.add(added);
  };

  const onPointerDown = (event: PointerEvent<SVGSVGElement>) => {
    if (event.button !== 0 || !event.isPrimary || press.current) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    event.currentTarget.setPointerCapture(event.pointerId);
    press.current = {
      pointerId: event.pointerId,
      left: bounds.left,
      top: bounds.top,
      startX: event.clientX - bounds.left,
      startY: event.clientY - bounds.top,
      slop: event.pointerType === 'mouse' ? MOUSE_CLICK_SLOP : TOUCH_CLICK_SLOP,
      stroke: null,
      strokeText: '',
    };
    rubberRef.current?.setAttribute('visibility', 'hidden');
  };

  const onPointerMove = (event: PointerEvent<SVGSVGElement>) => {
    const pressed = press.current;
    if (!pressed) {
      const rubber = rubberRef.current;
      if (!rubber || event.pointerType !== 'mouse') return;
      const bounds = event.currentTarget.getBoundingClientRect();
      rubber.setAttribute('x1', tip.current.x.toFixed(1));
      rubber.setAttribute('y1', tip.current.y.toFixed(1));
      rubber.setAttribute('x2', (event.clientX - bounds.left).toFixed(1));
      rubber.setAttribute('y2', (event.clientY - bounds.top).toFixed(1));
      rubber.setAttribute('visibility', 'visible');
      return;
    }
    if (event.pointerId !== pressed.pointerId) return;
    const x = event.clientX - pressed.left;
    const y = event.clientY - pressed.top;
    if (!pressed.stroke) {
      if (Math.hypot(x - pressed.startX, y - pressed.startY) <= pressed.slop) return;
      pressed.stroke = [pressed.startX, pressed.startY];
      pressed.strokeText = `${pressed.startX.toFixed(1)},${pressed.startY.toFixed(1)}`;
    }
    const stroke = pressed.stroke;
    if (Math.hypot(x - stroke[stroke.length - 2], y - stroke[stroke.length - 1]) < STROKE_SAMPLE_PIXELS) return;
    stroke.push(x, y);
    pressed.strokeText += ` ${x.toFixed(1)},${y.toFixed(1)}`;
    strokeRef.current?.setAttribute('points', pressed.strokeText);
  };

  const endPress = (event: PointerEvent<SVGSVGElement>, apply: boolean) => {
    const pressed = press.current;
    if (!pressed || event.pointerId !== pressed.pointerId) return;
    press.current = null;
    strokeRef.current?.setAttribute('points', '');
    if (!apply) return;
    const x = event.clientX - pressed.left;
    const y = event.clientY - pressed.top;
    if (pressed.stroke) {
      pressed.stroke.push(x, y);
      addPath(smoothStroke(simplifyStroke(pressed.stroke, STROKE_TOLERANCE_PIXELS), STROKE_SMOOTHING_PASSES));
      return;
    }
    const last = lastClick.current;
    const again = event.timeStamp - last.time < DOUBLE_CLICK_MS && Math.hypot(x - last.x, y - last.y) < DOUBLE_CLICK_PIXELS;
    last.time = event.timeStamp;
    last.x = x;
    last.y = y;
    // The second click of a double click lands on the point the first one made: it ends the drawing instead of adding it twice.
    if (again && points.length > 0) drawing.finish();
    else addPath([x, y]);
  };

  return (
    <svg
      ref={svgRef}
      className="stage__tools draw-layer"
      data-panning={drawing.panning || undefined}
      style={{ '--draw-color': color } as CSSProperties}
      aria-hidden="true"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={(event) => endPress(event, true)}
      onPointerCancel={(event) => endPress(event, false)}
      onPointerLeave={() => rubberRef.current?.setAttribute('visibility', 'hidden')}
    >
      <line ref={closingRef} className="draw-layer__closing" />
      <polyline ref={casingRef} className="draw-layer__casing" />
      <polyline ref={lineRef} className="draw-layer__line" />
      <line ref={rubberRef} className="draw-layer__rubber" visibility="hidden" />
      <polyline ref={strokeRef} className="draw-layer__line draw-layer__stroke" />
      <path ref={dotsRef} className="draw-layer__dots" />
      <g ref={startRef} className="draw-layer__end">
        <circle r={7} />
        <text y={-12}>{t.drawStart}</text>
      </g>
      <g ref={endRef} className="draw-layer__end" data-destination>
        <circle r={7} />
        <text y={-12}>{t.drawEnd}</text>
      </g>
    </svg>
  );
}

interface DrawBarProps {
  drawing: LegDrawing;
  fromName: string;
  toName: string;
}

/** Takes the transport's place while a leg is being drawn. */
export function DrawBar({ drawing, fromName, toName }: DrawBarProps) {
  const t = useMessages(editorMessages);
  return (
    <div className="draw-bar" role="toolbar" aria-label={t.drawToolbar}>
      <span className="draw-bar__title">
        <PenIcon size={16} />
        <span className="draw-bar__route">
          {fromName} → {toName}
        </span>
      </span>
      <Button variant="ghost" className="draw-bar__pan" aria-pressed={drawing.panning} title={t.moveMapTitle} onClick={drawing.togglePanning}>
        {t.moveMap}
      </Button>
      <Button variant="ghost" icon="undo" aria-label={t.undoPoint} title={t.undoPointTitle} disabled={drawing.marks.length === 0} onClick={drawing.undo}>
        <span className="draw-bar__label">{t.undoPoint}</span>
      </Button>
      <Button title={t.cancelTitle} onClick={drawing.cancel}>
        {t.cancel}
      </Button>
      <Button variant="primary" title={t.doneTitle} disabled={drawing.points.length === 0} onClick={drawing.finish}>
        {t.done}
      </Button>
    </div>
  );
}
