import { clamp } from './geo';
import type { Viewport } from './types';

export interface ProjectedView {
  x: number;
  y: number;
  zoom: number;
}

export interface FlightPath {
  start: ProjectedView;
  end: ProjectedView;
  startSpan: number;
  distance: number;
  initialFactor: number;
  initialCosh: number;
  initialSinh: number;
  length: number;
}

const CURVE = 1.42;
const CURVE_SQUARED = CURVE * CURVE;

export function ease(value: number): number {
  return value * value * (3 - 2 * value);
}

export function mix(start: number, end: number, progress: number): number {
  return start + (end - start) * progress;
}

export function interpolateHermite(start: number, end: number, startTangent: number, endTangent: number, progress: number): number {
  const squared = progress * progress;
  const cubed = squared * progress;
  return (2 * cubed - 3 * squared + 1) * start + (cubed - 2 * squared + progress) * startTangent
    + (-2 * cubed + 3 * squared) * end + (cubed - squared) * endTangent;
}

export function createFlight(start: ProjectedView, end: ProjectedView, viewport: Viewport): FlightPath {
  const startSpan = Math.max(viewport.width, viewport.height);
  const endSpan = startSpan / Math.pow(2, end.zoom - start.zoom);
  const distance = Math.hypot(end.x - start.x, end.y - start.y) * 512 * Math.pow(2, start.zoom);
  const ascent = (endSpan * endSpan - startSpan * startSpan + CURVE_SQUARED * CURVE_SQUARED * distance * distance)
    / (2 * startSpan * CURVE_SQUARED * distance);
  const descent = (endSpan * endSpan - startSpan * startSpan - CURVE_SQUARED * CURVE_SQUARED * distance * distance)
    / (2 * endSpan * CURVE_SQUARED * distance);
  const initialFactor = -Math.asinh(ascent);
  const length = (-Math.asinh(descent) - initialFactor) / CURVE;
  return { start, end, startSpan, distance, initialFactor, initialCosh: Math.cosh(initialFactor), initialSinh: Math.sinh(initialFactor), length };
}

export function fly(path: FlightPath, progress: number, output: ProjectedView): void {
  if (progress <= 0 || progress >= 1) {
    const endpoint = progress <= 0 ? path.start : path.end;
    output.x = endpoint.x;
    output.y = endpoint.y;
    output.zoom = endpoint.zoom;
    return;
  }
  if (path.distance < 0.000002 || !Number.isFinite(path.length)) {
    output.x = mix(path.start.x, path.end.x, progress);
    output.y = mix(path.start.y, path.end.y, progress);
    output.zoom = mix(path.start.zoom, path.end.zoom, progress);
    return;
  }
  const factor = path.initialFactor + CURVE * progress * path.length;
  const span = path.initialCosh / Math.cosh(factor);
  const position = clamp(path.startSpan * (path.initialCosh * Math.tanh(factor) - path.initialSinh)
    / (CURVE_SQUARED * path.distance), 0, 1);
  output.x = mix(path.start.x, path.end.x, position);
  output.y = mix(path.start.y, path.end.y, position);
  output.zoom = path.start.zoom - Math.log2(span);
}

export function interpolateView(start: ProjectedView, end: ProjectedView, progress: number, output: ProjectedView): void {
  output.x = mix(start.x, end.x, progress);
  output.y = mix(start.y, end.y, progress);
  output.zoom = mix(start.zoom, end.zoom, progress);
}

export function keepVisible(camera: ProjectedView, x: number, y: number, viewport: Viewport): void {
  const horizontalDistance = Math.abs(x - camera.x);
  const verticalDistance = Math.abs(y - camera.y);
  const horizontalScale = horizontalDistance === 0 ? Infinity : viewport.width * 0.34 / (512 * horizontalDistance);
  const verticalScale = verticalDistance === 0 ? Infinity : viewport.height * 0.28 / (512 * verticalDistance);
  camera.zoom = Math.min(camera.zoom, Math.log2(Math.min(horizontalScale, verticalScale)));
}
