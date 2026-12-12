// Land polygons on a lon/lat grid: whether a point is on land, and where a straight lon/lat segment crosses a coastline.
// Self-contained (type imports only) so the network build script can load it under Node too.
import type { LngLat } from '../../core/types';

interface TopologyGeometry {
  type: string;
  arcs?: unknown;
  geometries?: TopologyGeometry[];
}

/** The parts of a TopoJSON topology (world-atlas land or countries) this index reads. */
export interface LandTopology {
  transform?: { scale: [number, number]; translate: [number, number] };
  arcs: number[][][];
  objects: Record<string, TopologyGeometry>;
}

/** Where a ring split at ±180 crosses it; the ring is closed along the meridian from there to the pole it encloses (north unless it goes round the south pole). */
interface MeridianClosing {
  latitude: number;
  toNorthPole: boolean;
}

const CELL_DEGREES = 0.5;
const COLUMNS = 360 / CELL_DEGREES;
const ROWS = 180 / CELL_DEGREES;
const UNKNOWN = -1;
const KM_PER_DEGREE = 111.195;
const DEGREES_TO_RADIANS = Math.PI / 180;

const columnOf = (longitude: number): number => Math.min(COLUMNS - 1, Math.max(0, Math.floor((longitude + 180) / CELL_DEGREES)));
const rowOf = (latitude: number): number => Math.min(ROWS - 1, Math.max(0, Math.floor((latitude + 90) / CELL_DEGREES)));

function pointToSegmentSquared(pointX: number, pointY: number, startX: number, startY: number, endX: number, endY: number): number {
  const deltaX = endX - startX;
  const deltaY = endY - startY;
  const lengthSquared = deltaX * deltaX + deltaY * deltaY;
  const along = lengthSquared > 0 ? Math.min(1, Math.max(0, ((pointX - startX) * deltaX + (pointY - startY) * deltaY) / lengthSquared)) : 0;
  const offsetX = startX + along * deltaX - pointX;
  const offsetY = startY + along * deltaY - pointY;
  return offsetX * offsetX + offsetY * offsetY;
}

/** Squared distance between segments PQ and AB on the plane; 0 when they cross. */
function segmentsDistanceSquared(px: number, py: number, qx: number, qy: number, ax: number, ay: number, bx: number, by: number): number {
  const side = (x1: number, y1: number, x2: number, y2: number, x3: number, y3: number): number => Math.sign((x2 - x1) * (y3 - y1) - (y2 - y1) * (x3 - x1));
  if (side(px, py, qx, qy, ax, ay) * side(px, py, qx, qy, bx, by) < 0 && side(ax, ay, bx, by, px, py) * side(ax, ay, bx, by, qx, qy) < 0) return 0;
  return Math.min(
    pointToSegmentSquared(px, py, ax, ay, bx, by),
    pointToSegmentSquared(qx, qy, ax, ay, bx, by),
    pointToSegmentSquared(ax, ay, px, py, qx, qy),
    pointToSegmentSquared(bx, by, px, py, qx, qy),
  );
}

export class LandIndex {
  private readonly startX: Float64Array;
  private readonly startY: Float64Array;
  private readonly endX: Float64Array;
  private readonly endY: Float64Array;
  private readonly cellFirst: Uint32Array;
  private readonly cellSegments: Uint32Array;
  /** Per cell: whether its centre is on land (1), at sea (0), or not worked out yet. */
  private readonly centreOnLand = new Int8Array(COLUMNS * ROWS).fill(UNKNOWN);
  private readonly seenAt: Uint32Array;
  private query = 0;
  private readonly meridianClosings: readonly MeridianClosing[];

  /** `edges` holds x1, y1, x2, y2 per coastline segment, every one within [-180, 180]; an edge two polygons share is listed twice. */
  constructor(edges: Float64Array, meridianClosings: readonly MeridianClosing[] = []) {
    this.meridianClosings = meridianClosings;
    const count = edges.length / 4;
    this.startX = new Float64Array(count);
    this.startY = new Float64Array(count);
    this.endX = new Float64Array(count);
    this.endY = new Float64Array(count);
    this.seenAt = new Uint32Array(count);
    const cellCounts = new Uint32Array(COLUMNS * ROWS + 1);
    for (let segment = 0; segment < count; segment++) {
      const offset = segment * 4;
      this.startX[segment] = edges[offset];
      this.startY[segment] = edges[offset + 1];
      this.endX[segment] = edges[offset + 2];
      this.endY[segment] = edges[offset + 3];
      this.forEachCell(segment, (cell) => cellCounts[cell + 1]++);
    }
    for (let cell = 0; cell < COLUMNS * ROWS; cell++) cellCounts[cell + 1] += cellCounts[cell];
    this.cellFirst = cellCounts.slice();
    this.cellSegments = new Uint32Array(cellCounts[COLUMNS * ROWS]);
    for (let segment = 0; segment < count; segment++) this.forEachCell(segment, (cell) => (this.cellSegments[cellCounts[cell]++] = segment));
  }

  private forEachCell(segment: number, visit: (cell: number) => void): void {
    const firstColumn = columnOf(Math.min(this.startX[segment], this.endX[segment]));
    const lastColumn = columnOf(Math.max(this.startX[segment], this.endX[segment]));
    const firstRow = rowOf(Math.min(this.startY[segment], this.endY[segment]));
    const lastRow = rowOf(Math.max(this.startY[segment], this.endY[segment]));
    for (let row = firstRow; row <= lastRow; row++) {
      for (let column = firstColumn; column <= lastColumn; column++) visit(row * COLUMNS + column);
    }
  }

  private nextQuery(): number {
    if (++this.query === 0xffffffff) {
      this.seenAt.fill(0);
      this.query = 1;
    }
    return this.query;
  }

  private cellCentreOnLand(column: number, row: number): boolean {
    const cell = row * COLUMNS + column;
    if (this.centreOnLand[cell] !== UNKNOWN) return this.centreOnLand[cell] === 1;
    const x = -180 + (column + 0.5) * CELL_DEGREES;
    const y = -90 + (row + 0.5) * CELL_DEGREES;
    const query = this.nextQuery();
    let inside = false;
    // Parity of a ray running east along the row.
    for (let eastColumn = column; eastColumn < COLUMNS; eastColumn++) {
      const eastCell = row * COLUMNS + eastColumn;
      for (let index = this.cellFirst[eastCell]; index < this.cellFirst[eastCell + 1]; index++) {
        const segment = this.cellSegments[index];
        if (this.seenAt[segment] === query) continue;
        this.seenAt[segment] = query;
        const y1 = this.startY[segment];
        const y2 = this.endY[segment];
        if (y1 > y === y2 > y) continue;
        const x1 = this.startX[segment];
        if (x < x1 + ((y - y1) * (this.endX[segment] - x1)) / (y2 - y1)) inside = !inside;
      }
    }
    for (const closing of this.meridianClosings) if (closing.toNorthPole ? closing.latitude < y : closing.latitude > y) inside = !inside;
    this.centreOnLand[cell] = inside ? 1 : 0;
    return inside;
  }

  /** Crossings of the segment with coastline segments, as fractions along it; unsorted. Both ends within [-180, 180]. */
  private crossingsWithin(fromX: number, fromY: number, toX: number, toY: number, found: number[], scale = 1, base = 0): void {
    const firstColumn = columnOf(Math.min(fromX, toX));
    const lastColumn = columnOf(Math.max(fromX, toX));
    const firstRow = rowOf(Math.min(fromY, toY));
    const lastRow = rowOf(Math.max(fromY, toY));
    const deltaX = toX - fromX;
    const deltaY = toY - fromY;
    const query = this.nextQuery();
    for (let row = firstRow; row <= lastRow; row++) {
      for (let column = firstColumn; column <= lastColumn; column++) {
        const cell = row * COLUMNS + column;
        for (let index = this.cellFirst[cell]; index < this.cellFirst[cell + 1]; index++) {
          const segment = this.cellSegments[index];
          if (this.seenAt[segment] === query) continue;
          this.seenAt[segment] = query;
          const x1 = this.startX[segment];
          const y1 = this.startY[segment];
          const edgeX = this.endX[segment] - x1;
          const edgeY = this.endY[segment] - y1;
          const denominator = deltaX * edgeY - deltaY * edgeX;
          if (denominator === 0) continue;
          const offsetX = x1 - fromX;
          const offsetY = y1 - fromY;
          const along = (offsetX * edgeY - offsetY * edgeX) / denominator;
          const alongEdge = (offsetX * deltaY - offsetY * deltaX) / denominator;
          // Half-open on the coastline side, so a vertex two coastline segments share counts once.
          if (along >= 0 && along <= 1 && alongEdge >= 0 && alongEdge < 1) found.push(base + along * scale);
        }
      }
    }
  }

  /** Where the straight lon/lat segment from `from` to `to` crosses a coastline, as sorted fractions of its length.
   *  `to` may sit past ±180 from `from` (continuous longitudes). */
  crossings(from: LngLat, to: LngLat): number[] {
    const found: number[] = [];
    const fromX = from[0] - 360 * Math.round(from[0] / 360);
    const toX = fromX + (to[0] - from[0]);
    if (toX > 180 || toX < -180) {
      const edge = toX > 180 ? 180 : -180;
      const split = (edge - fromX) / (toX - fromX);
      const splitY = from[1] + (to[1] - from[1]) * split;
      this.crossingsWithin(fromX, from[1], edge, splitY, found, split, 0);
      this.crossingsWithin(-edge, splitY, toX - 2 * edge, to[1], found, 1 - split, split);
    } else {
      this.crossingsWithin(fromX, from[1], toX, to[1], found);
    }
    return found.sort((a, b) => a - b);
  }

  /** Whether the straight lon/lat segment stays more than `clearanceKm` from every coastline. A coarse coastline leaves out
   *  small islands and narrows its straits, so a way drawn across open water keeps its distance from it. */
  keepsClear(from: LngLat, to: LngLat, clearanceKm: number): boolean {
    const fromX = from[0] - 360 * Math.round(from[0] / 360);
    const toX = fromX + (to[0] - from[0]);
    if (toX <= 180 && toX >= -180) return this.keepsClearWithin(fromX, from[1], toX, to[1], clearanceKm);
    const edge = toX > 180 ? 180 : -180;
    const splitY = from[1] + ((to[1] - from[1]) * (edge - fromX)) / (toX - fromX);
    return this.keepsClearWithin(fromX, from[1], edge, splitY, clearanceKm) && this.keepsClearWithin(-edge, splitY, toX - 2 * edge, to[1], clearanceKm);
  }

  private keepsClearWithin(fromX: number, fromY: number, toX: number, toY: number, clearanceKm: number): boolean {
    // Kilometres on a plane true to scale at the segment's middle latitude.
    const yScale = KM_PER_DEGREE;
    const xScale = KM_PER_DEGREE * Math.max(0.01, Math.cos(((fromY + toY) / 2) * DEGREES_TO_RADIANS));
    const marginX = clearanceKm / xScale;
    const marginY = clearanceKm / yScale;
    const limit = clearanceKm * clearanceKm;
    const query = this.nextQuery();
    for (let row = rowOf(Math.min(fromY, toY) - marginY); row <= rowOf(Math.max(fromY, toY) + marginY); row++) {
      for (let column = columnOf(Math.min(fromX, toX) - marginX); column <= columnOf(Math.max(fromX, toX) + marginX); column++) {
        const cell = row * COLUMNS + column;
        for (let index = this.cellFirst[cell]; index < this.cellFirst[cell + 1]; index++) {
          const segment = this.cellSegments[index];
          if (this.seenAt[segment] === query) continue;
          this.seenAt[segment] = query;
          const distanceSquared = segmentsDistanceSquared(
            fromX * xScale, fromY * yScale, toX * xScale, toY * yScale,
            this.startX[segment] * xScale, this.startY[segment] * yScale, this.endX[segment] * xScale, this.endY[segment] * yScale,
          );
          if (distanceSquared <= limit) return false;
        }
      }
    }
    return true;
  }

  isLand(point: LngLat): boolean {
    const x = point[0] - 360 * Math.round(point[0] / 360);
    const column = columnOf(x);
    const row = rowOf(point[1]);
    const centre: LngLat = [-180 + (column + 0.5) * CELL_DEGREES, -90 + (row + 0.5) * CELL_DEGREES];
    const found: number[] = [];
    this.crossingsWithin(centre[0], centre[1], x, point[1], found);
    return this.cellCentreOnLand(column, row) !== (found.length % 2 === 1);
  }

  /** Longitudes, sorted, where the parallel at `latitude` crosses a coastline between `west` and `east`; in the frame of `west`, which may lie past ±180. */
  rowCrossings(latitude: number, west: number, east: number): number[] {
    const shift = 360 * Math.round(west / 360);
    const found: number[] = [];
    this.parallelCrossings(latitude, west - shift, Math.min(180, east - shift), shift, found);
    if (east - shift > 180) this.parallelCrossings(latitude, -180, east - shift - 360, shift + 360, found);
    return found.sort((a, b) => a - b);
  }

  private parallelCrossings(latitude: number, west: number, east: number, shift: number, found: number[]): void {
    const row = rowOf(latitude);
    const query = this.nextQuery();
    for (let column = columnOf(west); column <= columnOf(east); column++) {
      const cell = row * COLUMNS + column;
      for (let index = this.cellFirst[cell]; index < this.cellFirst[cell + 1]; index++) {
        const segment = this.cellSegments[index];
        if (this.seenAt[segment] === query) continue;
        this.seenAt[segment] = query;
        const y1 = this.startY[segment];
        const y2 = this.endY[segment];
        if (y1 > latitude === y2 > latitude) continue;
        const x1 = this.startX[segment];
        const x = x1 + ((latitude - y1) * (this.endX[segment] - x1)) / (y2 - y1);
        if (x >= west && x <= east) found.push(x + shift);
      }
    }
  }
}

/** Every polygon ring edge of the topology's `land` object (world-atlas land and countries files both have one),
 *  decoded from its (possibly quantized, delta-encoded) arcs. */
export function landIndexFromTopology(topology: LandTopology): LandIndex {
  const [scaleX, scaleY] = topology.transform?.scale ?? [1, 1];
  const [translateX, translateY] = topology.transform?.translate ?? [0, 0];
  const decoded = topology.arcs.map((arc) => {
    const points = new Float64Array(arc.length * 2);
    let x = 0;
    let y = 0;
    for (let index = 0; index < arc.length; index++) {
      if (topology.transform) {
        x += arc[index][0];
        y += arc[index][1];
        points[index * 2] = x * scaleX + translateX;
        points[index * 2 + 1] = y * scaleY + translateY;
      } else {
        points[index * 2] = arc[index][0];
        points[index * 2 + 1] = arc[index][1];
      }
    }
    return points;
  });

  const rings: number[][] = [];
  const collect = (geometry: TopologyGeometry): void => {
    if (geometry.type === 'GeometryCollection') geometry.geometries?.forEach(collect);
    else if (geometry.type === 'Polygon') rings.push(...(geometry.arcs as number[][]));
    else if (geometry.type === 'MultiPolygon') for (const polygon of geometry.arcs as number[][][]) rings.push(...polygon);
  };
  collect(topology.objects.land);

  const edges: number[] = [];
  const closings: MeridianClosing[] = [];
  for (const ring of rings) {
    const latitudes: number[] = [];
    for (const arc of ring) {
      const points = decoded[arc < 0 ? ~arc : arc];
      for (let index = 0; index + 3 < points.length; index += 2) {
        const x1 = points[index];
        const y1 = points[index + 1];
        const x2 = points[index + 2];
        const y2 = points[index + 3];
        const polar = y1 === y2 && Math.abs(y1) >= 89.9;
        if (Math.abs(x2 - x1) <= 180 || polar) {
          edges.push(x1, y1, x2, y2);
          continue;
        }
        // A ring merged across the antimeridian jumps from one side of the map to the other.
        const meridian = x1 > 0 ? 180 : -180;
        const span = x2 + 2 * meridian - x1;
        const latitude = span === 0 ? y1 : y1 + ((y2 - y1) * (meridian - x1)) / span;
        edges.push(x1, y1, meridian, latitude, -meridian, latitude, x2, y2);
        latitudes.push(latitude);
      }
    }
    // Crossing an odd number of times, the ring goes round a pole (Antarctica) and is closed towards that pole.
    const toNorthPole = latitudes.length % 2 === 0 || latitudes[0] > 0;
    for (const latitude of latitudes) closings.push({ latitude, toNorthPole });
  }
  return new LandIndex(Float64Array.from(edges), closings);
}
