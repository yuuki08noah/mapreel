import type { GeoJSON, Geometry, GeoJsonProperties, Position } from 'geojson';
import type { LngLat } from '../core/types';
import { distanceMeters } from '../core/geo';
import { intlLocale, LocalizedError } from '../i18n';
import { makeLongitudesContinuous, simplifyPath, wrapLongitude } from './geometry';
import type { ImportedStop } from './importers';
import { STOP_RADIUS_METERS } from './photoClusters';

const LEG_MAXIMUM_POINTS = 3000;
/** Past these a file is refused before any per-vertex work: no trip needs them and the page would freeze on it. */
const TRACK_MAXIMUM_VERTICES = 500_000;
const WAYPOINT_MAXIMUM = 1000;
/** Longest side of the vertex lookup grid, in cells; bounds what a lookup far from every vertex has to walk. */
const GRID_MAXIMUM_SIDE = 256;
/** Consecutive track points closer than this (~0.1 mm) are one point. */
const DUPLICATE_TOLERANCE_DEGREES = 1e-9;
const DEGREES_TO_RADIANS = Math.PI / 180;

interface Collected {
  waypoints: Waypoint[];
  /** One entry per feature, holding its line parts. */
  tracks: LngLat[][][];
  vertexCount: number;
}

interface Waypoint {
  name: string;
  lngLat: LngLat;
  takenAt?: number;
}

/** A stop pinned to a vertex of one continuous stretch of track. */
interface Anchor extends Waypoint {
  chain: number;
  vertex: number;
}

function toLngLat(position: Position): LngLat | null {
  const longitude = position[0];
  const latitude = position[1];
  return Number.isFinite(longitude) && Number.isFinite(latitude) && Math.abs(latitude) <= 90 ? [longitude, latitude] : null;
}

function toLine(positions: Position[]): LngLat[] {
  const line: LngLat[] = [];
  for (const position of positions) {
    const point = toLngLat(position);
    if (point) line.push(point);
  }
  return line;
}

function addLines(lines: Position[][], collected: Collected): void {
  for (const line of lines) collected.vertexCount += line.length;
  if (collected.vertexCount > TRACK_MAXIMUM_VERTICES) {
    throw new LocalizedError({
      en: `This route is too long. Use a file with ${TRACK_MAXIMUM_VERTICES.toLocaleString(intlLocale('en'))} coordinates or fewer.`,
      ko: `경로가 너무 깁니다. 좌표가 ${TRACK_MAXIMUM_VERTICES.toLocaleString(intlLocale('ko'))}개 이하인 파일을 사용하세요.`,
    });
  }
  collected.tracks.push(lines.map(toLine));
}

/** Sorts a geometry into waypoints (points) and tracks. Throws once the file exceeds the import limits. */
function collectGeometry(geometry: Geometry, properties: GeoJsonProperties, collected: Collected): void {
  switch (geometry.type) {
    case 'Point':
    case 'MultiPoint': {
      const rawName = properties?.name ?? properties?.title;
      const name = typeof rawName === 'string' || typeof rawName === 'number' ? String(rawName).trim() : '';
      const time = typeof properties?.time === 'string' ? Date.parse(properties.time) : Number.NaN;
      for (const position of geometry.type === 'Point' ? [geometry.coordinates] : geometry.coordinates) {
        const point = toLngLat(position);
        if (!point) continue;
        if (collected.waypoints.length === WAYPOINT_MAXIMUM) {
          throw new LocalizedError({
            en: `This file has too many points. Use a file with ${WAYPOINT_MAXIMUM.toLocaleString(intlLocale('en'))} points or fewer.`,
            ko: `지점이 너무 많습니다. 지점이 ${WAYPOINT_MAXIMUM.toLocaleString(intlLocale('ko'))}개 이하인 파일을 사용하세요.`,
          });
        }
        const waypoint: Waypoint = { name, lngLat: [wrapLongitude(point[0]), point[1]] };
        if (!Number.isNaN(time)) waypoint.takenAt = time;
        collected.waypoints.push(waypoint);
      }
      break;
    }
    case 'LineString':
      addLines([geometry.coordinates], collected);
      break;
    case 'MultiLineString':
      addLines(geometry.coordinates, collected);
      break;
    case 'GeometryCollection':
      for (const member of geometry.geometries) collectGeometry(member, properties, collected);
      break;
    default:
      break;
  }
}

/** Track vertices bucketed into a uniform longitude/latitude grid, so the vertex nearest to a point is found by
 *  looking at the cells around it instead of the whole track. */
class VertexGrid {
  private readonly longitudes: Float64Array;
  private readonly latitudes: Float64Array;
  private readonly west: number;
  private readonly east: number;
  private readonly south: number;
  private readonly north: number;
  private readonly columns: number;
  private readonly rows: number;
  private readonly cellWidth: number;
  private readonly cellHeight: number;
  /** The vertices of cell c are cellVertices[cellStarts[c] .. cellStarts[c + 1]), in ascending order. */
  private readonly cellStarts: Int32Array;
  private readonly cellVertices: Int32Array;
  private nearestVertex = 0;
  private nearestDistance = Infinity;

  /** `longitudes` must be wrapped to ±180. */
  constructor(longitudes: Float64Array, latitudes: Float64Array) {
    const vertexCount = longitudes.length;
    let west = Infinity;
    let east = -Infinity;
    let south = Infinity;
    let north = -Infinity;
    for (let vertex = 0; vertex < vertexCount; vertex++) {
      if (longitudes[vertex] < west) west = longitudes[vertex];
      if (longitudes[vertex] > east) east = longitudes[vertex];
      if (latitudes[vertex] < south) south = latitudes[vertex];
      if (latitudes[vertex] > north) north = latitudes[vertex];
    }
    // Cells are about square on the ground at the middle latitude, with roughly one cell per vertex.
    const groundWidth = (east - west) * Math.cos(((south + north) / 2) * DEGREES_TO_RADIANS);
    const groundHeight = north - south;
    const cellSize = Math.max(groundWidth, groundHeight) / Math.min(GRID_MAXIMUM_SIDE, Math.ceil(Math.sqrt(vertexCount)));
    const columns = cellSize > 0 ? Math.max(1, Math.ceil(groundWidth / cellSize)) : 1;
    const rows = cellSize > 0 ? Math.max(1, Math.ceil(groundHeight / cellSize)) : 1;
    const cellWidth = (east - west) / columns || 1;
    const cellHeight = (north - south) / rows || 1;

    const cellOfVertex = new Int32Array(vertexCount);
    const cellStarts = new Int32Array(columns * rows + 1);
    for (let vertex = 0; vertex < vertexCount; vertex++) {
      const column = Math.min(columns - 1, Math.floor((longitudes[vertex] - west) / cellWidth));
      const row = Math.min(rows - 1, Math.floor((latitudes[vertex] - south) / cellHeight));
      const cell = row * columns + column;
      cellOfVertex[vertex] = cell;
      cellStarts[cell + 1]++;
    }
    for (let cell = 0; cell < columns * rows; cell++) cellStarts[cell + 1] += cellStarts[cell];
    const nextSlot = cellStarts.slice(0, columns * rows);
    const cellVertices = new Int32Array(vertexCount);
    for (let vertex = 0; vertex < vertexCount; vertex++) cellVertices[nextSlot[cellOfVertex[vertex]]++] = vertex;

    this.longitudes = longitudes;
    this.latitudes = latitudes;
    this.west = west;
    this.east = east;
    this.south = south;
    this.north = north;
    this.columns = columns;
    this.rows = rows;
    this.cellWidth = cellWidth;
    this.cellHeight = cellHeight;
    this.cellStarts = cellStarts;
    this.cellVertices = cellVertices;
  }

  /** Index of the vertex nearest to the point (the lowest index among equally near ones). */
  nearest(longitude: number, latitude: number): number {
    const longitudeScale = Math.cos(latitude * DEGREES_TO_RADIANS);
    this.nearestVertex = 0;
    this.nearestDistance = Infinity;
    this.search(longitude, latitude, longitudeScale);
    // The same point one turn west and east: the nearest vertex may lie across the antimeridian.
    this.search(longitude - 360, latitude, longitudeScale);
    this.search(longitude + 360, latitude, longitudeScale);
    return this.nearestVertex;
  }

  /** Walks the cells in growing square rings around the point until no unvisited cell can hold a nearer vertex. */
  private search(longitude: number, latitude: number, longitudeScale: number): void {
    const outsideLongitude = Math.max(this.west - longitude, longitude - this.east, 0) * longitudeScale;
    const outsideLatitude = Math.max(this.south - latitude, latitude - this.north, 0);
    if (outsideLongitude * outsideLongitude + outsideLatitude * outsideLatitude > this.nearestDistance) return;

    const lastColumn = this.columns - 1;
    const lastRow = this.rows - 1;
    const column = Math.floor((longitude - this.west) / this.cellWidth);
    const row = Math.floor((latitude - this.south) / this.cellHeight);
    const ringDepth = Math.min(this.cellWidth * longitudeScale, this.cellHeight);
    const firstRing = Math.max(0, -column, column - lastColumn, -row, row - lastRow);
    const lastRing = Math.max(column, lastColumn - column, row, lastRow - row);
    for (let ring = firstRing; ring <= lastRing; ring++) {
      // A vertex in ring n lies more than n - 1 cells from the point along one axis.
      const unseenDistance = (ring - 1) * ringDepth;
      if (ring > 0 && unseenDistance * unseenDistance > this.nearestDistance) return;
      const top = row - ring;
      const bottom = row + ring;
      const left = column - ring;
      const right = column + ring;
      const fromColumn = Math.max(left, 0);
      const toColumn = Math.min(right, lastColumn);
      const fromRow = Math.max(top + 1, 0);
      const toRow = Math.min(bottom - 1, lastRow);
      if (top >= 0 && top <= lastRow) {
        for (let cellColumn = fromColumn; cellColumn <= toColumn; cellColumn++) this.scanCell(top * this.columns + cellColumn, longitude, latitude, longitudeScale);
      }
      if (ring > 0 && bottom <= lastRow && bottom >= 0) {
        for (let cellColumn = fromColumn; cellColumn <= toColumn; cellColumn++) this.scanCell(bottom * this.columns + cellColumn, longitude, latitude, longitudeScale);
      }
      if (left >= 0 && left <= lastColumn) {
        for (let cellRow = fromRow; cellRow <= toRow; cellRow++) this.scanCell(cellRow * this.columns + left, longitude, latitude, longitudeScale);
      }
      if (right <= lastColumn && right >= 0) {
        for (let cellRow = fromRow; cellRow <= toRow; cellRow++) this.scanCell(cellRow * this.columns + right, longitude, latitude, longitudeScale);
      }
    }
  }

  private scanCell(cell: number, longitude: number, latitude: number, longitudeScale: number): void {
    const end = this.cellStarts[cell + 1];
    for (let slot = this.cellStarts[cell]; slot < end; slot++) {
      const vertex = this.cellVertices[slot];
      const longitudeOffset = (this.longitudes[vertex] - longitude) * longitudeScale;
      const latitudeOffset = this.latitudes[vertex] - latitude;
      const distance = longitudeOffset * longitudeOffset + latitudeOffset * latitudeOffset;
      if (distance < this.nearestDistance || (distance === this.nearestDistance && vertex < this.nearestVertex)) {
        this.nearestDistance = distance;
        this.nearestVertex = vertex;
      }
    }
  }
}

/** Pins every waypoint to the track vertex nearest to it; result is indexed by chain. */
function pinWaypoints(chains: LngLat[][], waypoints: Waypoint[]): Anchor[][] {
  const anchorsByChain: Anchor[][] = chains.map(() => []);
  if (waypoints.length === 0) return anchorsByChain;

  let vertexCount = 0;
  for (const chain of chains) vertexCount += chain.length;
  const longitudes = new Float64Array(vertexCount);
  const latitudes = new Float64Array(vertexCount);
  const chainOffsets: number[] = [];
  let cursor = 0;
  for (const chain of chains) {
    chainOffsets.push(cursor);
    for (const point of chain) {
      longitudes[cursor] = wrapLongitude(point[0]);
      latitudes[cursor++] = point[1];
    }
  }

  const grid = new VertexGrid(longitudes, latitudes);
  for (const waypoint of waypoints) {
    const nearest = grid.nearest(waypoint.lngLat[0], waypoint.lngLat[1]);
    let chain = chainOffsets.length - 1;
    while (chainOffsets[chain] > nearest) chain--;
    anchorsByChain[chain].push({ ...waypoint, chain, vertex: nearest - chainOffsets[chain] });
  }
  return anchorsByChain;
}

/** Track between two anchors of the same chain, starting and ending exactly at the stops. */
function legBetween(chain: LngLat[], from: Anchor, to: Anchor): LngLat[] {
  const path: LngLat[] = [from.lngLat];
  for (let vertex = from.vertex; vertex <= to.vertex; vertex++) path.push(chain[vertex]);
  path.push(to.lngLat);
  makeLongitudesContinuous(path, from.lngLat[0]);

  let kept = 1;
  for (let index = 1; index < path.length; index++) {
    const point = path[index];
    const previous = path[kept - 1];
    if (Math.abs(point[0] - previous[0]) > DUPLICATE_TOLERANCE_DEGREES || Math.abs(point[1] - previous[1]) > DUPLICATE_TOLERANCE_DEGREES) path[kept++] = point;
  }
  path.length = kept;
  if (kept === 1) path.push(path[0]);
  return simplifyPath(path, LEG_MAXIMUM_POINTS);
}

/** Turns parsed track data into stops and the track between them.
 *  - Named points (waypoints) become stops, ordered along the track. Stops without a name come back with `name: ''`.
 *  - Each track also gets a stop at its start and end unless a waypoint is already there; parts of one track that
 *    continue within the stop radius (GPS pauses) are treated as one stretch.
 *  - `legGeometries[i]` is the track from stop i to stop i + 1, or `[]` where the file has no track between them. */
export function stopsFromGeoJson(input: GeoJSON): { stops: ImportedStop[]; legGeometries: LngLat[][] } {
  const collected: Collected = { waypoints: [], tracks: [], vertexCount: 0 };
  const features = input.type === 'FeatureCollection' ? input.features : [input];
  for (const feature of features) {
    if (feature.type !== 'Feature') collectGeometry(feature, null, collected);
    else if (feature.geometry) collectGeometry(feature.geometry, feature.properties, collected);
  }
  const { waypoints, tracks } = collected;

  const chains: LngLat[][] = [];
  for (const parts of tracks) {
    let chain: LngLat[] | null = null;
    for (const part of parts) {
      if (part.length < 2) continue;
      if (chain && distanceMeters(chain[chain.length - 1], part[0]) <= STOP_RADIUS_METERS) {
        for (const point of part) chain.push(point);
      } else {
        chain = part;
        chains.push(chain);
      }
    }
  }

  if (chains.length === 0) {
    return {
      stops: waypoints.map((waypoint) => ({ ...waypoint, photoIds: [] })),
      legGeometries: waypoints.slice(1).map(() => []),
    };
  }

  // Stops sit on the raw track endpoints: unwrapping a chain across ±180 leaves rounding noise in its longitudes.
  const chainEnds: Array<[start: LngLat, end: LngLat]> = [];
  for (const chain of chains) {
    const first = chain[0];
    const last = chain[chain.length - 1];
    chainEnds.push([[wrapLongitude(first[0]), first[1]], [wrapLongitude(last[0]), last[1]]]);
    makeLongitudesContinuous(chain, wrapLongitude(first[0]));
  }
  const anchorsByChain = pinWaypoints(chains, waypoints);

  const stops: ImportedStop[] = [];
  const legGeometries: LngLat[][] = [];
  let previous: Anchor | null = null;
  for (let chainIndex = 0; chainIndex < chains.length; chainIndex++) {
    const chain = chains[chainIndex];
    const [chainStart, chainEnd] = chainEnds[chainIndex];
    const lastVertex = chain.length - 1;
    const anchors = anchorsByChain[chainIndex].sort((a, b) => a.vertex - b.vertex);
    if (anchors.length > 0 && distanceMeters(anchors[0].lngLat, chainStart) <= STOP_RADIUS_METERS) {
      anchors[0].vertex = 0;
    } else {
      anchors.unshift({ name: '', lngLat: chainStart, chain: chainIndex, vertex: 0 });
    }
    const tail = anchors[anchors.length - 1];
    if (anchors.length > 1 && distanceMeters(tail.lngLat, chainEnd) <= STOP_RADIUS_METERS) {
      tail.vertex = lastVertex;
    } else {
      anchors.push({ name: '', lngLat: chainEnd, chain: chainIndex, vertex: lastVertex });
    }

    for (const anchor of anchors) {
      if (previous && previous.chain === anchor.chain) {
        legGeometries.push(legBetween(chain, previous, anchor));
      } else if (previous) {
        const previousStop = stops[stops.length - 1];
        const sameSpot = distanceMeters(previous.lngLat, anchor.lngLat) <= STOP_RADIUS_METERS;
        if (sameSpot && !(previous.name && anchor.name)) {
          // One track ends where the next begins: a single stop, which keeps its position so the finished leg still ends on it.
          if (!previousStop.name) {
            previousStop.name = anchor.name;
            previousStop.takenAt = anchor.takenAt;
          }
          previous = { ...anchor, lngLat: previous.lngLat };
          continue;
        }
        legGeometries.push([]);
      }
      const stop: ImportedStop = { name: anchor.name, lngLat: anchor.lngLat, photoIds: [] };
      if (anchor.takenAt !== undefined) stop.takenAt = anchor.takenAt;
      stops.push(stop);
      previous = anchor;
    }
  }
  return { stops, legGeometries };
}
