// Shortest ways over water near a coast, on a local lon/lat grid: where the sea-route network is too coarse to reach a port
// without cutting across an island or a cape. Self-contained (type imports only) so the network build script can load it too.
import type { LngLat } from '../../core/types';
import type { LandIndex } from './land';

const KM_PER_DEGREE = 111.195;
const DEGREES_TO_RADIANS = Math.PI / 180;
/** Crossing land costs this many times the distance: a ship goes well out of its way round an island, but a city inland still reaches the sea. */
const LAND_COST_FACTOR = 25;
/** Water next to land costs this many times the distance: the coarse land map draws narrow straits wider than they are. */
const SHORE_COST_FACTOR = 2;
/** Land costs this many times the distance until the first water: the way from a city inland to the sea, or to a river port. */
const INLAND_COST_FACTOR = 3;
const TARGET_CELLS_ACROSS = 140;
const SMALLEST_CELL_KM = 0.4;
const LARGEST_CELL_KM = 6;
const MARGIN_SHARE = 0.35;
const SMALLEST_MARGIN_KM = 8;

export function haversineKm(from: LngLat, to: LngLat): number {
  const latitudeDelta = (to[1] - from[1]) * DEGREES_TO_RADIANS;
  const longitudeDelta = (to[0] - from[0]) * DEGREES_TO_RADIANS;
  const haversine =
    Math.sin(latitudeDelta / 2) ** 2 + Math.cos(from[1] * DEGREES_TO_RADIANS) * Math.cos(to[1] * DEGREES_TO_RADIANS) * Math.sin(longitudeDelta / 2) ** 2;
  return 2 * 6371.0088 * Math.asin(Math.min(1, Math.sqrt(haversine)));
}

export interface LandStretches {
  /** On land from the start: a city inland, a river port. A path on land throughout is all leading. */
  leadingKm: number;
  /** On land between the first and the last time the path is at sea. */
  interiorKm: number;
  /** On land up to the end. */
  trailingKm: number;
}

export function landAlong(land: LandIndex, path: readonly LngLat[]): LandStretches {
  let total = 0;
  let leadingKm = 0;
  let leading = path.length > 0 && land.isLand(path[0]);
  let trailingKm = 0;
  for (let index = 1; index < path.length; index++) {
    const from = path[index - 1];
    const segmentKm = haversineKm(from, path[index]);
    const crossings = land.crossings(from, path[index]);
    let onLand = land.isLand(from);
    let previous = 0;
    for (let crossing = 0; crossing <= crossings.length; crossing++) {
      const at = crossing < crossings.length ? crossings[crossing] : 1;
      const stretchKm = (at - previous) * segmentKm;
      if (onLand) {
        total += stretchKm;
        trailingKm += stretchKm;
        if (leading) leadingKm += stretchKm;
      } else if (stretchKm > 0) {
        leading = false;
        trailingKm = 0;
      }
      if (crossing < crossings.length) onLand = !onLand;
      previous = at;
    }
  }
  if (leading) return { leadingKm: total, interiorKm: 0, trailingKm: 0 };
  return { leadingKm, interiorKm: Math.max(0, total - leadingKm - trailingKm), trailingKm };
}

/** Min-heap of grid cells by cost. */
class CellHeap {
  private cells = new Int32Array(64);
  private costs = new Float64Array(64);
  size = 0;

  push(cell: number, cost: number): void {
    if (this.size === this.cells.length) {
      const cells = new Int32Array(this.size * 2);
      cells.set(this.cells);
      this.cells = cells;
      const costs = new Float64Array(this.size * 2);
      costs.set(this.costs);
      this.costs = costs;
    }
    let index = this.size++;
    while (index > 0) {
      const parent = (index - 1) >> 1;
      if (this.costs[parent] <= cost) break;
      this.cells[index] = this.cells[parent];
      this.costs[index] = this.costs[parent];
      index = parent;
    }
    this.cells[index] = cell;
    this.costs[index] = cost;
  }

  /** Removes the cheapest cell; its cost is left in `poppedCost`. */
  pop(): number {
    const top = this.cells[0];
    this.poppedCost = this.costs[0];
    const lastCell = this.cells[--this.size];
    const lastCost = this.costs[this.size];
    let index = 0;
    for (;;) {
      let child = index * 2 + 1;
      if (child >= this.size) break;
      if (child + 1 < this.size && this.costs[child + 1] < this.costs[child]) child++;
      if (this.costs[child] >= lastCost) break;
      this.cells[index] = this.cells[child];
      this.costs[index] = this.costs[child];
      index = child;
    }
    this.cells[index] = lastCell;
    this.costs[index] = lastCost;
    return top;
  }

  poppedCost = 0;
}

export interface WaterRoutes {
  /** Per target: the cost of reaching it from the origin (km, land and shore weighted); Infinity when unreachable. */
  costs: Float64Array;
  /** The way to target `index`: origin, grid points, target. Longitudes continue from the origin's. */
  path(index: number): LngLat[];
}

/** Cheapest ways from `origin` to each of `targets` over a grid spanning them, preferring water. Target longitudes may be given in any turn. */
export function routeOverWater(land: LandIndex, origin: LngLat, targets: readonly LngLat[]): WaterRoutes {
  const continuousTargets = targets.map((target): LngLat => [target[0] - 360 * Math.round((target[0] - origin[0]) / 360), target[1]]);
  let west = origin[0];
  let east = origin[0];
  let south = origin[1];
  let north = origin[1];
  let extentKm = 0;
  for (const target of continuousTargets) {
    west = Math.min(west, target[0]);
    east = Math.max(east, target[0]);
    south = Math.min(south, target[1]);
    north = Math.max(north, target[1]);
    extentKm = Math.max(extentKm, haversineKm(origin, target));
  }
  const cellKm = Math.min(LARGEST_CELL_KM, Math.max(SMALLEST_CELL_KM, extentKm / TARGET_CELLS_ACROSS));
  const marginKm = Math.max(SMALLEST_MARGIN_KM, extentKm * MARGIN_SHARE);
  const middleLatitudeCosine = Math.max(0.05, Math.cos(((south + north) / 2) * DEGREES_TO_RADIANS));
  const latitudeStep = cellKm / KM_PER_DEGREE;
  const longitudeStep = latitudeStep / middleLatitudeCosine;
  south = Math.max(-89.9, south - marginKm / KM_PER_DEGREE);
  north = Math.min(89.9, north + marginKm / KM_PER_DEGREE);
  west -= marginKm / KM_PER_DEGREE / middleLatitudeCosine;
  east += marginKm / KM_PER_DEGREE / middleLatitudeCosine;
  const columns = Math.max(2, Math.ceil((east - west) / longitudeStep));
  const rows = Math.max(2, Math.ceil((north - south) / latitudeStep));

  const onLand = new Uint8Array(columns * rows);
  const rowStepKm = new Float64Array(rows);
  for (let row = 0; row < rows; row++) {
    const latitude = south + (row + 0.5) * latitudeStep;
    rowStepKm[row] = longitudeStep * KM_PER_DEGREE * Math.cos(latitude * DEGREES_TO_RADIANS);
    const crossings = land.rowCrossings(latitude, west, east);
    let inside = land.isLand([west, latitude]);
    let next = 0;
    for (let column = 0; column < columns; column++) {
      const longitude = west + (column + 0.5) * longitudeStep;
      while (next < crossings.length && crossings[next] < longitude) {
        inside = !inside;
        next++;
      }
      if (inside) onLand[row * columns + column] = 1;
    }
  }
  const factor = new Float32Array(columns * rows).fill(1);
  for (let cell = 0; cell < columns * rows; cell++) {
    if (!onLand[cell]) continue;
    factor[cell] = LAND_COST_FACTOR;
    const column = cell % columns;
    const row = (cell - column) / columns;
    for (let neighbourRow = Math.max(0, row - 1); neighbourRow <= Math.min(rows - 1, row + 1); neighbourRow++) {
      for (let neighbourColumn = Math.max(0, column - 1); neighbourColumn <= Math.min(columns - 1, column + 1); neighbourColumn++) {
        const neighbour = neighbourRow * columns + neighbourColumn;
        if (!onLand[neighbour]) factor[neighbour] = SHORE_COST_FACTOR;
      }
    }
  }

  const cellOf = (point: LngLat): number => {
    const column = Math.min(columns - 1, Math.max(0, Math.floor((point[0] - west) / longitudeStep)));
    const row = Math.min(rows - 1, Math.max(0, Math.floor((point[1] - south) / latitudeStep)));
    return row * columns + column;
  };
  const centreOf = (cell: number): LngLat => [west + ((cell % columns) + 0.5) * longitudeStep, south + (Math.floor(cell / columns) + 0.5) * latitudeStep];

  const targetsByCell = new Map<number, number[]>();
  continuousTargets.forEach((target, index) => {
    const cell = cellOf(target);
    const list = targetsByCell.get(cell);
    if (list) list.push(index);
    else targetsByCell.set(cell, [index]);
  });

  // A state is a cell on one of two layers: still on the land the trip starts from (0), or past the first water (1).
  const cells = columns * rows;
  const factorOf = (state: number): number => (state < cells ? INLAND_COST_FACTOR : factor[state - cells]);
  const cost = new Float64Array(cells * 2).fill(Infinity);
  const previous = new Int32Array(cells * 2).fill(-1);
  const settled = new Uint8Array(cells * 2);
  const targetCosts = new Float64Array(targets.length).fill(Infinity);
  const targetStates = new Int32Array(targets.length).fill(-1);
  let unsettledTargets = targets.length;
  const heap = new CellHeap();
  const startCell = cellOf(origin);
  const start = onLand[startCell] ? startCell : startCell + cells;
  cost[start] = haversineKm(origin, centreOf(startCell)) * factorOf(start);
  heap.push(start, cost[start]);
  while (heap.size > 0 && unsettledTargets > 0) {
    const state = heap.pop();
    if (settled[state]) continue;
    settled[state] = 1;
    const stateCost = heap.poppedCost;
    const atSea = state >= cells;
    const cell = atSea ? state - cells : state;
    const factorHere = factorOf(state);
    for (const index of targetsByCell.get(cell) ?? []) {
      if (targetStates[index] >= 0) continue;
      targetCosts[index] = stateCost + haversineKm(centreOf(cell), continuousTargets[index]) * factorHere;
      targetStates[index] = state;
      unsettledTargets--;
    }
    const column = cell % columns;
    const row = (cell - column) / columns;
    for (let rowOffset = -1; rowOffset <= 1; rowOffset++) {
      const neighbourRow = row + rowOffset;
      if (neighbourRow < 0 || neighbourRow >= rows) continue;
      const horizontalKm = (rowStepKm[row] + rowStepKm[neighbourRow]) / 2;
      for (let columnOffset = -1; columnOffset <= 1; columnOffset++) {
        const neighbourColumn = column + columnOffset;
        if ((rowOffset === 0 && columnOffset === 0) || neighbourColumn < 0 || neighbourColumn >= columns) continue;
        const neighbourCell = neighbourRow * columns + neighbourColumn;
        const neighbour = atSea || !onLand[neighbourCell] ? neighbourCell + cells : neighbourCell;
        if (settled[neighbour]) continue;
        const stepKm = Math.hypot(columnOffset * horizontalKm, rowOffset * cellKm);
        const nextCost = stateCost + (stepKm / 2) * (factorHere + factorOf(neighbour));
        if (nextCost < cost[neighbour]) {
          cost[neighbour] = nextCost;
          previous[neighbour] = state;
          heap.push(neighbour, nextCost);
        }
      }
    }
  }

  return {
    costs: targetCosts,
    path(index) {
      const reversed: LngLat[] = [continuousTargets[index]];
      for (let state = targetStates[index]; state >= 0; state = previous[state]) reversed.push(centreOf(state % cells));
      reversed.push([origin[0], origin[1]]);
      return reversed.reverse();
    },
  };
}

/** Whether the straight segment keeps `clearanceKm` from land away from its ends; up to `endKm` (and at most a quarter of the way)
 *  from each end it may come closer, as it must to leave a port. */
export function keepsClearAwayFromEnds(land: LandIndex, from: LngLat, to: LngLat, clearanceKm: number, endKm: number): boolean {
  const endShare = Math.min(0.25, endKm / Math.max(haversineKm(from, to), 1e-9));
  const along = (share: number): LngLat => [from[0] + (to[0] - from[0]) * share, from[1] + (to[1] - from[1]) * share];
  return land.keepsClear(along(endShare), along(1 - endShare), clearanceKm);
}

/** Drops every point a straight line can skip without crossing more coast: from each kept point, on to the farthest point
 *  within `lookAhead` it sees over water, keeping `clearanceKm` from land but near the two points.
 *  Points on land (inland stretches, river ports) are always kept. */
export function pullTight(land: LandIndex, path: readonly LngLat[], lookAhead = 64, longestKm = 400, clearanceKm = 0): LngLat[] {
  if (path.length <= 2) return path.slice();
  const onLand = path.map((point) => land.isLand(point));
  const kept: LngLat[] = [path[0]];
  let anchor = 0;
  while (anchor < path.length - 1) {
    let next = anchor + 1;
    if (!onLand[anchor]) {
      const limit = Math.min(path.length - 1, anchor + lookAhead);
      for (let candidate = limit; candidate > anchor + 1; candidate--) {
        if (onLand[candidate] || haversineKm(path[anchor], path[candidate]) > longestKm) continue;
        const from = path[anchor];
        const to = path[candidate];
        const seen = land.crossings(from, to).length === 0 && (clearanceKm === 0 || keepsClearAwayFromEnds(land, from, to, clearanceKm, clearanceKm * 2));
        if (seen) {
          next = candidate;
          break;
        }
      }
    }
    kept.push(path[next]);
    anchor = next;
  }
  return kept;
}

const REFINE_LAND_KM = 0.5;
const REFINE_DEPTH = 3;

/** `path` with each stretch between two points at sea that still crosses land routed again on a grid of its own, finer for being smaller. */
export function refineOverWater(land: LandIndex, path: readonly LngLat[], depth = 0): LngLat[] {
  const onLand = path.map((point) => land.isLand(point));
  const refined: LngLat[] = [path[0]];
  let anchor = 0;
  for (let index = 1; index < path.length; index++) {
    if (onLand[index] && index < path.length - 1) continue;
    const stretch = path.slice(anchor, index + 1);
    if (depth < REFINE_DEPTH && !onLand[anchor] && !onLand[index] && landAlong(land, stretch).interiorKm > REFINE_LAND_KM) {
      const routes = routeOverWater(land, path[anchor], [path[index]]);
      if (Number.isFinite(routes.costs[0])) {
        const detour = refineOverWater(land, pullTight(land, routes.path(0)), depth + 1);
        if (landAlong(land, detour).interiorKm < landAlong(land, stretch).interiorKm) stretch.splice(0, stretch.length, ...detour);
      }
    }
    for (let step = 1; step < stretch.length; step++) refined.push(stretch[step]);
    anchor = index;
  }
  return refined;
}
