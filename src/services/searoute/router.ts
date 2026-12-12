// Boat routes over the sea-lane network: each end joins the network at the junction that makes the whole trip shortest,
// over water where a straight line would cut across land, and A* finds the way between.
import type { LngLat } from '../../core/types';
import type { LandIndex } from './land';
import { haversineKm, keepsClearAwayFromEnds, landAlong, pullTight, refineOverWater, routeOverWater } from './waterGrid';

/** The network as scripts/build-searoute.mjs writes it. */
export interface SeaNetworkData {
  /** Longitude and latitude steps from the node before, in 1/1000 degree. */
  nodes: number[];
  /** Per node, how many links go to a later node. */
  counts: number[];
  /** Per such link, the step from the node (or from the node's previous link) to the later node. */
  steps: number[];
}

const QUANTUM = 1000;
const EARTH_RADIUS_KM = 6371.0088;
const DEGREES_TO_RADIANS = Math.PI / 180;
const GRID_DEGREES = 1;
const GRID_COLUMNS = 360 / GRID_DEGREES;
const GRID_ROWS = 180 / GRID_DEGREES;
/** Every point at sea has a lane junction well within this many grid cells. */
const MAXIMUM_RING = 40;
/** Junctions considered for joining the network at each end. */
const JOIN_CANDIDATES = 12;
/** A join runs off the lanes, so it counts this many times its length: the route takes to the lanes near the port rather than late. */
const JOIN_COST_FACTOR = 2;
/** A straight join or crossing may touch this much land between its ends, for coastlines drawn coarser than the network. */
const CLEAR_LAND_KM = 0.3;
/** A straight line may run this far over land to leave a city inland or reach a river port. */
const INLAND_KM = 3;
/** Away from its ends a straight join or crossing keeps this far from land, which the coarse land map may draw with a strait too wide or an island missing. */
const CLEARANCE_KM = 3;
/** Near its ends, the ports, a straight line is exempt from the clearance up to this far. */
const CLEARANCE_EXEMPT_END_KM = 8;
/** Trips shorter than this go straight when nothing is in the way. */
const DIRECT_MAXIMUM_KM = 1000;
/** Trips shorter than this may leave the lanes, which are sparse along some coasts, for a way of their own over open water... */
const OPEN_WATER_MAXIMUM_KM = 600;
/** ...when that costs less even counted this many times over. */
const OPEN_WATER_COST_FACTOR = 1.25;
/** A short cut on such a way keeps this far from land, but near its two points. */
const OPEN_WATER_CLEARANCE_KM = 3;
const PULL_LOOK_AHEAD = 48;
const PULL_LONGEST_KM = 3000;
/** A short cut off the lanes keeps this far from land: near the coast the lanes know better than the land map. */
const PULL_CLEARANCE_KM = 5;
/** Points along the route at most this far apart, so a long open-sea lane is drawn the way it was checked against land. */
const DENSIFY_STEP_KM = 20;
/** Corners are rounded off by cutting at most this far back along each side, then half that on a second pass. */
const CORNER_CUT_KM = 8;
const CORNER_PASSES = 2;
const CORNER_CLEARANCE_KM = 1;

interface Join {
  node: number;
  costKm: number;
  /** The way from the trip's end to the junction where a straight line would cross land; worked out only for the join the route takes. */
  way: (() => LngLat[]) | null;
}

class NodeHeap {
  private nodes = new Int32Array(256);
  private keys = new Float64Array(256);
  size = 0;

  push(node: number, key: number): void {
    if (this.size === this.nodes.length) {
      const nodes = new Int32Array(this.size * 2);
      nodes.set(this.nodes);
      this.nodes = nodes;
      const keys = new Float64Array(this.size * 2);
      keys.set(this.keys);
      this.keys = keys;
    }
    let index = this.size++;
    while (index > 0) {
      const parent = (index - 1) >> 1;
      if (this.keys[parent] <= key) break;
      this.nodes[index] = this.nodes[parent];
      this.keys[index] = this.keys[parent];
      index = parent;
    }
    this.nodes[index] = node;
    this.keys[index] = key;
  }

  pop(): number {
    const top = this.nodes[0];
    const lastNode = this.nodes[--this.size];
    const lastKey = this.keys[this.size];
    let index = 0;
    for (;;) {
      let child = index * 2 + 1;
      if (child >= this.size) break;
      if (child + 1 < this.size && this.keys[child + 1] < this.keys[child]) child++;
      if (this.keys[child] >= lastKey) break;
      this.nodes[index] = this.nodes[child];
      this.keys[index] = this.keys[child];
      index = child;
    }
    this.nodes[index] = lastNode;
    this.keys[index] = lastKey;
    return top;
  }
}

export class SeaRouter {
  private readonly longitudes: Float64Array;
  private readonly latitudes: Float64Array;
  /** Unit vectors of the nodes, for fast great-circle distances. */
  private readonly unit: Float64Array;
  private readonly linkFirst: Int32Array;
  private readonly linkTarget: Int32Array;
  private readonly linkKm: Float64Array;
  private readonly cellFirst: Int32Array;
  private readonly cellNodes: Int32Array;

  constructor(
    data: SeaNetworkData,
    private readonly land: LandIndex,
  ) {
    const count = data.nodes.length / 2;
    this.longitudes = new Float64Array(count);
    this.latitudes = new Float64Array(count);
    this.unit = new Float64Array(count * 3);
    let x = 0;
    let y = 0;
    for (let node = 0; node < count; node++) {
      x += data.nodes[node * 2];
      y += data.nodes[node * 2 + 1];
      const longitude = x / QUANTUM;
      const latitude = y / QUANTUM;
      this.longitudes[node] = longitude;
      this.latitudes[node] = latitude;
      const cosine = Math.cos(latitude * DEGREES_TO_RADIANS);
      this.unit[node * 3] = cosine * Math.cos(longitude * DEGREES_TO_RADIANS);
      this.unit[node * 3 + 1] = cosine * Math.sin(longitude * DEGREES_TO_RADIANS);
      this.unit[node * 3 + 2] = Math.sin(latitude * DEGREES_TO_RADIANS);
    }

    const degree = new Int32Array(count + 1);
    const linkFrom = new Int32Array(data.steps.length);
    const linkTo = new Int32Array(data.steps.length);
    let link = 0;
    for (let node = 0; node < count; node++) {
      let target = node;
      for (let index = 0; index < data.counts[node]; index++, link++) {
        target += data.steps[link];
        linkFrom[link] = node;
        linkTo[link] = target;
        degree[node + 1]++;
        degree[target + 1]++;
      }
    }
    for (let node = 0; node < count; node++) degree[node + 1] += degree[node];
    this.linkFirst = degree.slice();
    this.linkTarget = new Int32Array(link * 2);
    this.linkKm = new Float64Array(link * 2);
    for (let index = 0; index < link; index++) {
      const from = linkFrom[index];
      const to = linkTo[index];
      const lengthKm = this.distanceKm(from, to);
      this.linkTarget[degree[from]] = to;
      this.linkKm[degree[from]++] = lengthKm;
      this.linkTarget[degree[to]] = from;
      this.linkKm[degree[to]++] = lengthKm;
    }

    const cellCounts = new Int32Array(GRID_COLUMNS * GRID_ROWS + 1);
    const cellOfNode = new Int32Array(count);
    for (let node = 0; node < count; node++) {
      cellOfNode[node] = this.cellAt(this.longitudes[node], this.latitudes[node]);
      cellCounts[cellOfNode[node] + 1]++;
    }
    for (let cell = 0; cell < GRID_COLUMNS * GRID_ROWS; cell++) cellCounts[cell + 1] += cellCounts[cell];
    this.cellFirst = cellCounts.slice();
    this.cellNodes = new Int32Array(count);
    for (let node = 0; node < count; node++) this.cellNodes[cellCounts[cellOfNode[node]]++] = node;
  }

  private cellAt(longitude: number, latitude: number): number {
    const column = ((Math.floor((longitude + 180) / GRID_DEGREES) % GRID_COLUMNS) + GRID_COLUMNS) % GRID_COLUMNS;
    const row = Math.min(GRID_ROWS - 1, Math.max(0, Math.floor((latitude + 90) / GRID_DEGREES)));
    return row * GRID_COLUMNS + column;
  }

  private distanceKm(from: number, to: number): number {
    const chord = Math.hypot(this.unit[from * 3] - this.unit[to * 3], this.unit[from * 3 + 1] - this.unit[to * 3 + 1], this.unit[from * 3 + 2] - this.unit[to * 3 + 2]);
    return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, chord / 2));
  }

  private point(node: number): LngLat {
    return [this.longitudes[node], this.latitudes[node]];
  }

  /** Whether a straight line from `from` to `to` keeps off land, but for a short way out of a city inland or into a river port,
   *  and keeps its distance from the coast away from its ends. */
  private clear(from: LngLat, to: LngLat): boolean {
    const stretches = landAlong(this.land, [from, to]);
    return (
      stretches.interiorKm <= CLEAR_LAND_KM &&
      stretches.leadingKm <= INLAND_KM &&
      stretches.trailingKm <= INLAND_KM &&
      keepsClearAwayFromEnds(this.land, from, to, CLEARANCE_KM, CLEARANCE_EXEMPT_END_KM)
    );
  }

  /** The `count` nodes nearest to `point`, nearest first. */
  private nearestNodes(point: LngLat, count: number): number[] {
    const column = Math.floor((point[0] + 180) / GRID_DEGREES);
    const row = Math.floor((point[1] + 90) / GRID_DEGREES);
    const found: Array<{ node: number; km: number }> = [];
    for (let ring = 0; ring <= MAXIMUM_RING; ring++) {
      // Everything in this ring is at least this far: whole cells lie between it and the point.
      const nearestLatitude = Math.min(89, Math.abs(point[1]) + ring * GRID_DEGREES);
      const ringKm = Math.max(0, ring - 1) * GRID_DEGREES * 111.19 * Math.cos(nearestLatitude * DEGREES_TO_RADIANS);
      if (found.length >= count && ringKm > found[count - 1].km) break;
      for (let rowOffset = -ring; rowOffset <= ring; rowOffset++) {
        const cellRow = row + rowOffset;
        if (cellRow < 0 || cellRow >= GRID_ROWS) continue;
        const onEdge = Math.abs(rowOffset) === ring;
        const columnStep = onEdge || ring === 0 ? 1 : 2 * ring;
        for (let columnOffset = -ring; columnOffset <= ring; columnOffset += columnStep) {
          const cell = cellRow * GRID_COLUMNS + ((((column + columnOffset) % GRID_COLUMNS) + GRID_COLUMNS) % GRID_COLUMNS);
          for (let index = this.cellFirst[cell]; index < this.cellFirst[cell + 1]; index++) {
            const node = this.cellNodes[index];
            found.push({ node, km: haversineKm(point, this.point(node)) });
          }
        }
      }
      found.sort((a, b) => a.km - b.km);
      if (found.length > count) found.length = count;
    }
    return found.slice(0, count).map((entry) => entry.node);
  }

  /** Ways to join the network from `end`: straight where that stays off land, otherwise over water on a local grid. */
  private joins(end: LngLat): Join[] {
    const nodes = this.nearestNodes(end, JOIN_CANDIDATES);
    const targets = nodes.map((node) => this.point(node));
    const endOnLand = this.land.isLand(end);
    // A lane over land on the map runs on a river or a lake the map leaves out: from land, going there straight is as good as a lane.
    const alongRiver = targets.map((target) => endOnLand && this.land.isLand(target) && this.land.crossings(end, target).length === 0);
    const clear = targets.map((target, index) => alongRiver[index] || this.clear(end, target));
    const routes = clear.every(Boolean) ? null : routeOverWater(this.land, end, targets);
    return nodes.map((node, index): Join => {
      if (alongRiver[index]) return { node, costKm: haversineKm(end, targets[index]), way: null };
      if (!routes || clear[index]) return { node, costKm: haversineKm(end, targets[index]) * JOIN_COST_FACTOR, way: null };
      return { node, costKm: routes.costs[index] * JOIN_COST_FACTOR, way: () => refineOverWater(this.land, pullTight(this.land, routes.path(index))) };
    });
  }

  /** A* from the origin's joins to the destination's; null when no lane connects them. */
  private networkPath(
    origins: readonly Join[],
    destinations: readonly Join[],
    destination: LngLat,
  ): { nodes: number[]; origin: Join; destination: Join; costKm: number } | null {
    const count = this.longitudes.length;
    const goal = count;
    const cost = new Float64Array(count + 1).fill(Infinity);
    const previous = new Int32Array(count + 1).fill(-1);
    const settled = new Uint8Array(count + 1);
    const originJoin = new Map<number, Join>();
    const destinationJoin = new Map<number, Join>();
    const heap = new NodeHeap();
    const destinationUnit = toUnit(destination);
    const remainingKm = (node: number): number => {
      const chord = Math.hypot(this.unit[node * 3] - destinationUnit[0], this.unit[node * 3 + 1] - destinationUnit[1], this.unit[node * 3 + 2] - destinationUnit[2]);
      return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, chord / 2));
    };
    for (const join of destinations) {
      if (Number.isFinite(join.costKm) && join.costKm < (destinationJoin.get(join.node)?.costKm ?? Infinity)) destinationJoin.set(join.node, join);
    }
    for (const join of origins) {
      if (!Number.isFinite(join.costKm) || join.costKm >= cost[join.node]) continue;
      cost[join.node] = join.costKm;
      originJoin.set(join.node, join);
      heap.push(join.node, join.costKm + remainingKm(join.node));
    }
    while (heap.size > 0) {
      const node = heap.pop();
      if (settled[node]) continue;
      settled[node] = 1;
      if (node === goal) break;
      const nodeCost = cost[node];
      const exit = destinationJoin.get(node);
      if (exit && nodeCost + exit.costKm < cost[goal]) {
        cost[goal] = nodeCost + exit.costKm;
        previous[goal] = node;
        heap.push(goal, cost[goal]);
      }
      for (let index = this.linkFirst[node]; index < this.linkFirst[node + 1]; index++) {
        const next = this.linkTarget[index];
        if (settled[next]) continue;
        const nextCost = nodeCost + this.linkKm[index];
        if (nextCost >= cost[next]) continue;
        cost[next] = nextCost;
        previous[next] = node;
        heap.push(next, nextCost + remainingKm(next));
      }
    }
    if (!settled[goal]) return null;
    const nodes: number[] = [];
    for (let node = previous[goal]; node >= 0; node = previous[node]) nodes.push(node);
    nodes.reverse();
    return { nodes, origin: originJoin.get(nodes[0]) as Join, destination: destinationJoin.get(nodes[nodes.length - 1]) as Join, costKm: cost[goal] };
  }

  /** The way a boat goes from `from` to `to`, both ends exact, longitudes continuous from `from`'s; null when the network joins them nowhere. */
  route(from: LngLat, to: LngLat): LngLat[] | null {
    const target: LngLat = [to[0] - 360 * Math.round((to[0] - from[0]) / 360), to[1]];
    const directKm = haversineKm(from, target);
    if (directKm <= DIRECT_MAXIMUM_KM && this.clear(from, target)) return densify([from, target]);

    const found = this.networkPath(this.joins(from), this.joins(to), to);
    if (directKm <= OPEN_WATER_MAXIMUM_KM) {
      const open = routeOverWater(this.land, from, [target]);
      if (open.costs[0] * OPEN_WATER_COST_FACTOR < (found?.costKm ?? Infinity)) {
        const way = refineOverWater(this.land, pullTight(this.land, open.path(0), PULL_LOOK_AHEAD, PULL_LONGEST_KM, OPEN_WATER_CLEARANCE_KM));
        return densify(roundCorners(this.land, way));
      }
    }
    if (!found) return null;
    const path: LngLat[] = [];
    const appendContinuous = (point: LngLat): void => {
      const reference = path.length > 0 ? path[path.length - 1][0] : from[0];
      path.push([point[0] - 360 * Math.round((point[0] - reference) / 360), point[1]]);
    };
    for (const point of found.origin.way?.() ?? [from]) appendContinuous(point);
    for (const node of found.nodes) appendContinuous(this.point(node));
    const arrival = found.destination.way?.() ?? [to];
    for (let index = arrival.length - 1; index >= 0; index--) appendContinuous(arrival[index]);
    return densify(roundCorners(this.land, pullTight(this.land, dropRepeats(path), PULL_LOOK_AHEAD, PULL_LONGEST_KM, PULL_CLEARANCE_KM)));
  }
}

function toUnit(point: LngLat): [number, number, number] {
  const cosine = Math.cos(point[1] * DEGREES_TO_RADIANS);
  return [cosine * Math.cos(point[0] * DEGREES_TO_RADIANS), cosine * Math.sin(point[0] * DEGREES_TO_RADIANS), Math.sin(point[1] * DEGREES_TO_RADIANS)];
}

/** Chaikin corner cutting where the rounded corner stays at sea, so the boat turns rather than pivots; the ends stay exact. */
function roundCorners(land: LandIndex, path: readonly LngLat[]): LngLat[] {
  let current = path;
  for (let pass = 0; pass < CORNER_PASSES; pass++) {
    const rounded: LngLat[] = [current[0]];
    for (let index = 1; index < current.length - 1; index++) {
      const previous = current[index - 1];
      const corner = current[index];
      const next = current[index + 1];
      const beforeKm = haversineKm(previous, corner);
      const afterKm = haversineKm(corner, next);
      const cutKm = Math.min(CORNER_CUT_KM / 2 ** pass, beforeKm / 4, afterKm / 4);
      const entry: LngLat = [corner[0] + ((previous[0] - corner[0]) * cutKm) / beforeKm, corner[1] + ((previous[1] - corner[1]) * cutKm) / beforeKm];
      const exit: LngLat = [corner[0] + ((next[0] - corner[0]) * cutKm) / afterKm, corner[1] + ((next[1] - corner[1]) * cutKm) / afterKm];
      const staysAtSea = cutKm > 0 && !land.isLand(corner) && land.keepsClear(entry, exit, CORNER_CLEARANCE_KM);
      if (staysAtSea) rounded.push(entry, exit);
      else rounded.push(corner);
    }
    rounded.push(current[current.length - 1]);
    current = rounded;
  }
  return current.slice();
}

function dropRepeats(path: LngLat[]): LngLat[] {
  return path.filter((point, index) => index === 0 || point[0] !== path[index - 1][0] || point[1] !== path[index - 1][1]);
}

/** Extra points along every step longer than DENSIFY_STEP_KM, straight in longitude and latitude like the lanes. */
function densify(path: readonly LngLat[]): LngLat[] {
  const dense: LngLat[] = [path[0]];
  for (let index = 1; index < path.length; index++) {
    const from = path[index - 1];
    const to = path[index];
    const steps = Math.ceil(haversineKm(from, to) / DENSIFY_STEP_KM);
    for (let step = 1; step < steps; step++) {
      const fraction = step / steps;
      dense.push([from[0] + (to[0] - from[0]) * fraction, from[1] + (to[1] - from[1]) * fraction]);
    }
    dense.push(to);
  }
  return dense;
}
