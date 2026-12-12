// Builds src/services/searoute/network.json: the offline sea-lane network boats follow (routing.ts, mode 'sea').
// Source: Eurostat MARNET, marnet_plus_5km (https://github.com/eurostat/searoute, EUPL-1.2), with every lane that cuts across
// Natural Earth 10m land (world-atlas, public domain) rerouted round it; canals, rivers and lakes stay as they are.
// Usage: node scripts/build-searoute.mjs   (Node 23.6+, which loads the TypeScript helpers; the download is kept in
// node_modules/.cache/mapreel-searoute; SEAROUTE_CACHE overrides)
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { landIndexFromTopology } from '../src/services/searoute/land.ts';
import { haversineKm, landAlong, pullTight, refineOverWater, routeOverWater } from '../src/services/searoute/waterGrid.ts';

const SOURCE_FILE = 'marnet_plus_5km.gpkg';
const SOURCE_URL = `https://raw.githubusercontent.com/eurostat/searoute/master/modules/core/src/main/resources/marnet/${SOURCE_FILE}`;
const CACHE_DIRECTORY = process.env.SEAROUTE_CACHE ?? fileURLToPath(new URL('../node_modules/.cache/mapreel-searoute/', import.meta.url));
const LAND_FILE = fileURLToPath(new URL('../node_modules/world-atlas/land-10m.json', import.meta.url));
const OUTPUT_FILE = fileURLToPath(new URL('../src/services/searoute/network.json', import.meta.url));

/** Coordinates are kept in thousandths of a degree (about 100 m). */
const QUANTUM = 1000;
/** Lane ends this close are one junction. */
const MERGE_KM = 0.5;
/** A lane crossing more land than this between its ends is rerouted over water. */
const REPAIR_LAND_KM = 0.5;
/** A detour longer than this many times the lane (plus the allowance) means the lane goes through a canal or a river: kept. */
const DETOUR_RATIO = 3;
const DETOUR_ALLOWANCE_KM = 50;

async function loadSource() {
  const cached = `${CACHE_DIRECTORY}/${SOURCE_FILE}`;
  try {
    await readFile(cached);
  } catch {
    const response = await fetch(SOURCE_URL);
    if (!response.ok) throw new Error(`HTTP ${response.status} for ${SOURCE_FILE}`);
    await mkdir(CACHE_DIRECTORY, { recursive: true });
    await writeFile(cached, Buffer.from(await response.arrayBuffer()));
  }
  return cached;
}

/** GeoPackage LineStrings: a GP header with an optional envelope, then WKB. */
function readLanes(file) {
  const database = new DatabaseSync(file, { readOnly: true });
  const table = database.prepare("select table_name from gpkg_geometry_columns where upper(geometry_type_name) = 'LINESTRING'").get().table_name;
  const rows = database.prepare(`select geometry, pass from "${table}"`).all();
  database.close();
  const envelopeBytes = [0, 32, 48, 48, 64];
  return rows.map((row) => {
    const blob = Buffer.from(row.geometry);
    if (blob.toString('latin1', 0, 2) !== 'GP') throw new Error('Not a GeoPackage geometry');
    let offset = 8 + envelopeBytes[(blob[3] >> 1) & 7];
    const littleEndian = blob[offset] === 1;
    const readUint = (at) => (littleEndian ? blob.readUInt32LE(at) : blob.readUInt32BE(at));
    const readDouble = (at) => (littleEndian ? blob.readDoubleLE(at) : blob.readDoubleBE(at));
    if (readUint(offset + 1) !== 2) throw new Error('Expected a LineString');
    const count = readUint(offset + 5);
    offset += 9;
    const points = [];
    for (let index = 0; index < count; index++, offset += 16) points.push([readDouble(offset), readDouble(offset + 8)]);
    return { points, pass: row.pass };
  });
}

/** Lane network as quantized junctions and links between them. */
class Network {
  constructor() {
    this.x = [];
    this.y = [];
    this.indexByKey = new Map();
    this.links = new Map();
  }

  node(point) {
    let x = Math.round(point[0] * QUANTUM);
    const y = Math.round(point[1] * QUANTUM);
    // The antimeridian is one line: a lane ending at -180 meets the lane going on from +180.
    if (x <= -180 * QUANTUM) x = 180 * QUANTUM;
    else if (x > 180 * QUANTUM) x -= 360 * QUANTUM;
    const key = `${x},${y}`;
    let index = this.indexByKey.get(key);
    if (index === undefined) {
      index = this.x.length;
      this.x.push(x);
      this.y.push(y);
      this.indexByKey.set(key, index);
    }
    return index;
  }

  point(index) {
    return [this.x[index] / QUANTUM, this.y[index] / QUANTUM];
  }

  link(from, to, pass) {
    if (from === to) return;
    const key = from < to ? `${from},${to}` : `${to},${from}`;
    const existing = this.links.get(key);
    this.links.set(key, { from: Math.min(from, to), to: Math.max(from, to), pass: Boolean(pass) || Boolean(existing?.pass) });
  }
}

/** `to` moved by whole turns next to `from`. */
const nextTo = (from, to) => [to[0] - 360 * Math.round((to[0] - from[0]) / 360), to[1]];

function mergeCloseNodes(network) {
  const parent = network.x.map((_, index) => index);
  const find = (index) => {
    while (parent[index] !== index) index = parent[index] = parent[parent[index]];
    return index;
  };
  const bucketSize = 0.01 * QUANTUM;
  const buckets = new Map();
  network.x.forEach((x, index) => {
    const key = `${Math.floor(x / bucketSize)},${Math.floor(network.y[index] / bucketSize)}`;
    (buckets.get(key) ?? buckets.set(key, []).get(key)).push(index);
  });
  for (const [key, members] of buckets) {
    const [bucketX, bucketY] = key.split(',').map(Number);
    for (let offsetX = -1; offsetX <= 1; offsetX++) {
      for (let offsetY = -1; offsetY <= 1; offsetY++) {
        for (const other of buckets.get(`${bucketX + offsetX},${bucketY + offsetY}`) ?? []) {
          for (const index of members) {
            if (other <= index) continue;
            if (haversineKm(network.point(index), network.point(other)) < MERGE_KM) parent[find(other)] = find(index);
          }
        }
      }
    }
  }
  const merged = new Network();
  const remap = network.x.map((_, index) => merged.node(network.point(find(index))));
  for (const link of network.links.values()) merged.link(remap[link.from], remap[link.to], link.pass);
  return merged;
}

/** Reroutes every lane that crosses land between its ends; returns how many were rerouted and how many kept. */
function repairLanes(network, land) {
  const repaired = new Network();
  const remap = network.x.map((_, index) => repaired.node(network.point(index)));
  let rerouted = 0;
  let kept = 0;
  for (const link of network.links.values()) {
    const from = network.point(link.from);
    const to = nextTo(from, network.point(link.to));
    const laneLandKm = link.pass ? 0 : landAlong(land, [from, to]).interiorKm;
    if (laneLandKm <= REPAIR_LAND_KM) {
      repaired.link(remap[link.from], remap[link.to], link.pass);
      continue;
    }
    const routes = routeOverWater(land, from, [to]);
    const path = Number.isFinite(routes.costs[0]) ? refineOverWater(land, pullTight(land, routes.path(0))) : [];
    let lengthKm = 0;
    for (let index = 1; index < path.length; index++) lengthKm += haversineKm(path[index - 1], path[index]);
    const pathLandKm = path.length < 2 ? Infinity : landAlong(land, path).interiorKm;
    if (pathLandKm > Math.max(REPAIR_LAND_KM, laneLandKm / 4) || lengthKm > haversineKm(from, to) * DETOUR_RATIO + DETOUR_ALLOWANCE_KM) {
      repaired.link(remap[link.from], remap[link.to], link.pass);
      kept++;
      continue;
    }
    let previous = remap[link.from];
    for (let index = 1; index < path.length - 1; index++) {
      const node = repaired.node(path[index]);
      repaired.link(previous, node, false);
      previous = node;
    }
    repaired.link(previous, remap[link.to], false);
    rerouted++;
  }
  return { network: repaired, rerouted, kept };
}

/** The connected part holding most nodes, renumbered along a Hilbert curve so neighbours get close numbers. */
function compactLargestComponent(network) {
  const neighbours = network.x.map(() => []);
  for (const link of network.links.values()) {
    neighbours[link.from].push(link.to);
    neighbours[link.to].push(link.from);
  }
  const component = new Int32Array(network.x.length).fill(-1);
  const sizes = [];
  for (let start = 0; start < network.x.length; start++) {
    if (component[start] >= 0 || neighbours[start].length === 0) continue;
    const id = sizes.length;
    let size = 0;
    const stack = [start];
    component[start] = id;
    while (stack.length > 0) {
      const node = stack.pop();
      size++;
      for (const next of neighbours[node]) {
        if (component[next] >= 0) continue;
        component[next] = id;
        stack.push(next);
      }
    }
    sizes.push(size);
  }
  const largest = sizes.indexOf(Math.max(...sizes));
  const kept = [];
  for (let index = 0; index < network.x.length; index++) if (component[index] === largest) kept.push(index);
  const hilbert = (index) => hilbertIndex(Math.floor(((network.x[index] / QUANTUM + 180) / 360) * 65535), Math.floor(((network.y[index] / QUANTUM + 90) / 180) * 65535));
  const order = kept.map((index) => [hilbert(index), index]).sort((a, b) => a[0] - b[0]).map(([, index]) => index);
  const compact = new Network();
  const remap = new Map(order.map((index) => [index, compact.node(network.point(index))]));
  for (const link of network.links.values()) {
    if (remap.has(link.from)) compact.link(remap.get(link.from), remap.get(link.to), link.pass);
  }
  return { network: compact, dropped: network.x.length - kept.length, components: sizes.length };
}

/** Position along a Hilbert curve over a 65536 × 65536 grid. */
function hilbertIndex(x, y) {
  let index = 0;
  for (let size = 32768; size > 0; size >>= 1) {
    const right = (x & size) > 0 ? 1 : 0;
    const up = (y & size) > 0 ? 1 : 0;
    index += size * size * ((3 * right) ^ up);
    if (up === 0) {
      if (right === 1) {
        x = size - 1 - x;
        y = size - 1 - y;
      }
      [x, y] = [y, x];
    }
  }
  return index;
}

/** Nodes as alternating longitude and latitude steps from the node before; links as, per node, how many go to a later node,
 *  then each of those as the step from the node (or from its previous link). */
function encode(network) {
  const nodes = [];
  let previousX = 0;
  let previousY = 0;
  for (let index = 0; index < network.x.length; index++) {
    nodes.push(network.x[index] - previousX, network.y[index] - previousY);
    previousX = network.x[index];
    previousY = network.y[index];
  }
  const later = network.x.map(() => []);
  for (const link of network.links.values()) later[link.from].push(link.to);
  const counts = [];
  const steps = [];
  later.forEach((targets, index) => {
    targets.sort((a, b) => a - b);
    counts.push(targets.length);
    let previous = index;
    for (const target of targets) {
      steps.push(target - previous);
      previous = target;
    }
  });
  return { nodes, counts, steps };
}

const land = landIndexFromTopology(JSON.parse(await readFile(LAND_FILE, 'utf8')));
const lanes = readLanes(await loadSource());
let network = new Network();
for (const lane of lanes) {
  let previous = network.node(lane.points[0]);
  for (let index = 1; index < lane.points.length; index++) {
    const node = network.node(lane.points[index]);
    network.link(previous, node, lane.pass);
    previous = node;
  }
}
const sourceNodes = network.x.length;
network = mergeCloseNodes(network);
const repair = repairLanes(network, land);
const compact = compactLargestComponent(repair.network);
network = compact.network;

const { nodes, counts, steps } = encode(network);
const output = JSON.stringify({
  source:
    'Eurostat MARNET marnet_plus_5km, https://github.com/eurostat/searoute (EUPL-1.2), lanes over land rerouted against Natural Earth 10m land. ' +
    `Coordinates in 1/${QUANTUM} degree.`,
  nodes,
  counts,
  steps,
});
await writeFile(OUTPUT_FILE, output);
console.log(
  `${sourceNodes} source nodes -> ${network.x.length} nodes, ${network.links.size} links ` +
    `(${repair.rerouted} lanes rerouted over water, ${repair.kept} kept through canals, rivers or lakes; ` +
    `${compact.components - 1} detached parts, ${compact.dropped} nodes, dropped); ` +
    `${(output.length / 1024).toFixed(0)} KB, ${(gzipSync(output, { level: 9 }).length / 1024).toFixed(0)} KB gzipped -> ${OUTPUT_FILE}`,
);
