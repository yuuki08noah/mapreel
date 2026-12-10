import type { GeoJSON, Geometry, GeoJsonProperties, Position } from 'geojson';
import type { LngLat } from '../core/types';
import { distanceMeters } from '../core/geo';
import { makeLongitudesContinuous, simplifyPath, wrapLongitude } from './geometry';
import type { ImportedStop } from './importers';
import { STOP_RADIUS_METERS } from './photoClusters';

const LEG_MAXIMUM_POINTS = 3000;
/** Consecutive track points closer than this (~0.1 mm) are one point. */
const DUPLICATE_TOLERANCE_DEGREES = 1e-9;
const DEGREES_TO_RADIANS = Math.PI / 180;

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

/** Sorts a geometry into waypoints (points) and tracks (one entry per feature, holding its line parts). */
function collectGeometry(geometry: Geometry, properties: GeoJsonProperties, waypoints: Waypoint[], tracks: LngLat[][][]): void {
  switch (geometry.type) {
    case 'Point':
    case 'MultiPoint': {
      const rawName = properties?.name ?? properties?.title;
      const name = typeof rawName === 'string' || typeof rawName === 'number' ? String(rawName).trim() : '';
      const time = typeof properties?.time === 'string' ? Date.parse(properties.time) : Number.NaN;
      for (const position of geometry.type === 'Point' ? [geometry.coordinates] : geometry.coordinates) {
        const point = toLngLat(position);
        if (!point) continue;
        const waypoint: Waypoint = { name, lngLat: [wrapLongitude(point[0]), point[1]] };
        if (!Number.isNaN(time)) waypoint.takenAt = time;
        waypoints.push(waypoint);
      }
      break;
    }
    case 'LineString':
      tracks.push([toLine(geometry.coordinates)]);
      break;
    case 'MultiLineString':
      tracks.push(geometry.coordinates.map(toLine));
      break;
    case 'GeometryCollection':
      for (const member of geometry.geometries) collectGeometry(member, properties, waypoints, tracks);
      break;
    default:
      break;
  }
}

/** Pins every waypoint to the track vertex nearest to it; result is indexed by chain.
 *  Coordinates go into flat typed arrays first: this is waypoints × vertices work on tracks of 100k+ points. */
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

  for (const waypoint of waypoints) {
    const longitude = waypoint.lngLat[0];
    const latitude = waypoint.lngLat[1];
    const longitudeScale = Math.cos(latitude * DEGREES_TO_RADIANS);
    let nearest = 0;
    let nearestDistance = Infinity;
    for (let index = 0; index < vertexCount; index++) {
      let longitudeOffset = longitudes[index] - longitude;
      if (longitudeOffset > 180) longitudeOffset -= 360;
      else if (longitudeOffset < -180) longitudeOffset += 360;
      longitudeOffset *= longitudeScale;
      const latitudeOffset = latitudes[index] - latitude;
      const distance = longitudeOffset * longitudeOffset + latitudeOffset * latitudeOffset;
      if (distance < nearestDistance) {
        nearestDistance = distance;
        nearest = index;
      }
    }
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
  const waypoints: Waypoint[] = [];
  const tracks: LngLat[][][] = [];
  const features = input.type === 'FeatureCollection' ? input.features : [input];
  for (const feature of features) {
    if (feature.type !== 'Feature') collectGeometry(feature, null, waypoints, tracks);
    else if (feature.geometry) collectGeometry(feature.geometry, feature.properties, waypoints, tracks);
  }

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
