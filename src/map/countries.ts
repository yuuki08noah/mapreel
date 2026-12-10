import type { Feature, FeatureCollection, MultiLineString, MultiPolygon, Point, Polygon, Position } from 'geojson';
import type { feature as topojsonFeature, mesh as topojsonMesh } from 'topojson-client';
import atlasUrl from 'world-atlas/countries-50m.json?url';
import type { LngLat } from '../core/types';
import { unwrapLongitude } from './routeGeometry';

/** ISO 3166-1 numeric -> alpha-2, packed as 3 digits + 2 letters per country. */
const NUMERIC_TO_ALPHA2 =
  '004AF008AL010AQ012DZ016AS020AD024AO028AG031AZ032AR036AU040AT044BS048BH050BD051AM052BB056BE060BM064BT068BO070BA072BW074BV076BR084BZ086IO090SB092VG096BN' +
  '100BG104MM108BI112BY116KH120CM124CA132CV136KY140CF144LK148TD152CL156CN158TW162CX166CC170CO174KM175YT178CG180CD184CK188CR191HR192CU196CY' +
  '203CZ204BJ208DK212DM214DO218EC222SV226GQ231ET232ER233EE234FO238FK239GS242FJ246FI248AX250FR254GF258PF260TF262DJ266GA268GE270GM275PS276DE288GH292GI296KI' +
  '300GR304GL308GD312GP316GU320GT324GN328GY332HT334HM336VA340HN344HK348HU352IS356IN360ID364IR368IQ372IE376IL380IT384CI388JM392JP398KZ' +
  '400JO404KE408KP410KR414KW417KG418LA422LB426LS428LV430LR434LY438LI440LT442LU446MO450MG454MW458MY462MV466ML470MT474MQ478MR480MU484MX492MC496MN498MD499ME' +
  '500MS504MA508MZ512OM516NA520NR524NP528NL531CW533AW534SX535BQ540NC548VU554NZ558NI562NE566NG570NU574NF578NO580MP581UM583FM584MH585PW586PK591PA598PG' +
  '600PY604PE608PH612PN616PL620PT624GW626TL630PR634QA638RE642RO643RU646RW652BL654SH659KN660AI662LC663MF666PM670VC674SM678ST682SA686SN688RS690SC694SL' +
  '702SG703SK704VN705SI706SO710ZA716ZW724ES728SS729SD732EH740SR744SJ748SZ752SE756CH760SY762TJ764TH768TG772TK776TO780TT784AE788TN792TR795TM796TC798TV' +
  '800UG804UA807MK818EG826GB831GG832JE833IM834TZ840US850VI854BF858UY860UZ862VE876WF882WS887YE894ZM';

/** Atlas shapes without an ISO numeric id, matched by their atlas name. `labelled` keeps disputed areas unnamed. */
const UNNUMBERED_SHAPES: Record<string, { alpha2: string; labelled: boolean }> = {
  Kosovo: { alpha2: 'XK', labelled: true },
  'N. Cyprus': { alpha2: 'CY', labelled: false },
  Somaliland: { alpha2: 'SO', labelled: false },
};

export type CountryShape = Feature<Polygon | MultiPolygon, { name: string }>;
export type CountryLabel = Feature<Point, { name: string; minZoom: number; size: number; priority: number }>;

export interface CountryAtlas {
  /** Country polygons; feature ids are 1-based integers usable with feature-state. */
  shapes: FeatureCollection<Polygon | MultiPolygon, { name: string }>;
  /** Shared borders only (no coastlines), each drawn once. */
  borders: Feature<MultiLineString>;
  coastline: Feature<MultiLineString>;
  labels: FeatureCollection<Point, CountryLabel['properties']>;
  /** Feature ids for an ISO alpha-2 code (several when territories are separate shapes). */
  idsForCode(alpha2: string): readonly number[];
  /** Feature id of the country containing the point, or 0 over open sea. */
  idAt(lngLat: LngLat): number;
}

let atlasPromise: Promise<CountryAtlas> | null = null;

/** Loads and converts the bundled world atlas once; the data and topojson stay out of the startup bundle. */
export function loadCountryAtlas(): Promise<CountryAtlas> {
  atlasPromise ??= buildAtlas().catch((error: unknown) => {
    atlasPromise = null;
    throw error;
  });
  return atlasPromise;
}

type Topology = Parameters<typeof topojsonFeature>[0];
type TopologyObject = Parameters<typeof topojsonMesh>[1];

async function buildAtlas(): Promise<CountryAtlas> {
  const [topojson, response] = await Promise.all([import('topojson-client'), fetch(atlasUrl)]);
  if (!response.ok) throw new Error(`world atlas request failed: ${response.status}`);
  const topology = (await response.json()) as Topology;
  const countriesObject = topology.objects.countries;

  const converted = topojson.feature(topology, countriesObject) as unknown as FeatureCollection<Polygon | MultiPolygon, { name: string }>;
  const alpha2ByNumeric = new Map<string, string>();
  for (let offset = 0; offset < NUMERIC_TO_ALPHA2.length; offset += 5) {
    alpha2ByNumeric.set(NUMERIC_TO_ALPHA2.slice(offset, offset + 3), NUMERIC_TO_ALPHA2.slice(offset + 3, offset + 5));
  }
  const regionNames =
    typeof Intl.DisplayNames === 'function'
      ? [new Intl.DisplayNames('ko', { type: 'region' }), new Intl.DisplayNames('ko', { type: 'region', style: 'short' })]
      : [];

  const idsByCode = new Map<string, number[]>();
  const bounds = new Float64Array(converted.features.length * 4);
  const labels: CountryLabel[] = [];
  const labelIndexByCode = new Map<string, number>();

  converted.features.forEach((shape, index) => {
    const atlasName = shape.properties.name;
    const featureId = index + 1;
    const unnumbered = UNNUMBERED_SHAPES[atlasName];
    const alpha2 = alpha2ByNumeric.get(String(shape.id ?? '')) ?? unnumbered?.alpha2;
    shape.id = featureId;
    shape.geometry = planarGeometry(shape.geometry);
    writeBounds(shape.geometry, bounds, index * 4);

    if (!alpha2) return;
    const ids = idsByCode.get(alpha2);
    if (ids) ids.push(featureId);
    else idsByCode.set(alpha2, [featureId]);

    if (unnumbered && !unnumbered.labelled) return;
    const anchor = largestPolygonAnchor(shape.geometry);
    if (!anchor) return;
    const label: CountryLabel = {
      type: 'Feature',
      geometry: { type: 'Point', coordinates: anchor.point },
      properties: { name: localizedName(regionNames, alpha2, atlasName), ...labelTier(anchor.area), priority: -anchor.area },
    };
    const existing = labelIndexByCode.get(alpha2);
    if (existing === undefined) {
      labelIndexByCode.set(alpha2, labels.length);
      labels.push(label);
    } else if (label.properties.priority < labels[existing].properties.priority) {
      labels[existing] = label;
    }
  });

  const borders = planarLines(topojson.mesh(topology, countriesObject as TopologyObject, (a, b) => a !== b));
  const coastline = planarLines(topojson.mesh(topology, countriesObject as TopologyObject, (a, b) => a === b));
  const shapes = converted.features;
  const noIds: readonly number[] = [];

  return {
    shapes: converted,
    borders,
    coastline,
    labels: { type: 'FeatureCollection', features: labels },
    idsForCode: (alpha2) => idsByCode.get(alpha2.toUpperCase()) ?? noIds,
    idAt(lngLat) {
      const longitude = ((((lngLat[0] + 180) % 360) + 360) % 360) - 180;
      const latitude = lngLat[1];
      for (let index = 0; index < shapes.length; index++) {
        const offset = index * 4;
        if (latitude < bounds[offset + 1] || latitude > bounds[offset + 3]) continue;
        // Shapes that cross the antimeridian continue past +-180, so the point is tried one turn over as well.
        for (let turn = -360; turn <= 360; turn += 360) {
          const shifted = longitude + turn;
          if (shifted >= bounds[offset] && shifted <= bounds[offset + 2] && geometryContains(shapes[index].geometry, shifted, latitude)) return index + 1;
        }
      }
      return 0;
    },
  };
}

/** Names where browsers disagree (Safari says 중국 본토) or CLDR's form reads oddly on a map. */
const KOREAN_NAME_OVERRIDES: Record<string, string> = { CN: '중국', CD: '콩고민주공화국', CG: '콩고' };

/** Korean name of the region; CLDR's short form wins where it is shorter (홍콩 over 홍콩(중국 특별행정구)). */
function localizedName(regionNames: Intl.DisplayNames[], alpha2: string, fallback: string): string {
  let best: string | undefined = KOREAN_NAME_OVERRIDES[alpha2];
  if (best) return best;
  for (const names of regionNames) {
    try {
      const name = names.of(alpha2);
      if (name && name !== alpha2 && (best === undefined || name.length < best.length)) best = name;
    } catch {
      // Unknown region code for this runtime's locale data: fall through to the atlas name.
    }
  }
  return best ?? fallback;
}

/** Bigger countries get bigger labels that appear earlier; `area` is in cosine-corrected square degrees. */
function labelTier(area: number): { minZoom: number; size: number } {
  if (area > 250) return { minZoom: 0, size: 14 };
  if (area > 60) return { minZoom: 1.6, size: 12.5 };
  if (area > 12) return { minZoom: 2.6, size: 11.5 };
  if (area > 1.5) return { minZoom: 3.6, size: 11 };
  return { minZoom: 4.8, size: 10.5 };
}

function polygonsOf(geometry: Polygon | MultiPolygon): Position[][][] {
  return geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
}

function writeBounds(geometry: Polygon | MultiPolygon, target: Float64Array, offset: number): void {
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  for (const polygon of polygonsOf(geometry)) {
    for (const point of polygon[0]) {
      if (point[0] < west) west = point[0];
      if (point[0] > east) east = point[0];
      if (point[1] < south) south = point[1];
      if (point[1] > north) north = point[1];
    }
  }
  target[offset] = west;
  target[offset + 1] = south;
  target[offset + 2] = east;
  target[offset + 3] = north;
}

/** Centroid of the biggest landmass, so a label sits on the mainland rather than between islands. */
function largestPolygonAnchor(geometry: Polygon | MultiPolygon): { point: [number, number]; area: number } | null {
  let best: { point: [number, number]; area: number } | null = null;
  for (const polygon of polygonsOf(geometry)) {
    const ring = polygon[0];
    let twiceArea = 0;
    let centroidX = 0;
    let centroidY = 0;
    for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index++) {
      const cross = ring[previous][0] * ring[index][1] - ring[index][0] * ring[previous][1];
      twiceArea += cross;
      centroidX += (ring[previous][0] + ring[index][0]) * cross;
      centroidY += (ring[previous][1] + ring[index][1]) * cross;
    }
    if (twiceArea === 0) continue;
    const latitude = centroidY / (3 * twiceArea);
    const area = Math.abs(twiceArea / 2) * Math.cos((latitude * Math.PI) / 180);
    if (!best || area > best.area) best = { point: [centroidX / (3 * twiceArea), latitude], area };
  }
  return best;
}

function ringContains(ring: Position[], longitude: number, latitude: number): boolean {
  let inside = false;
  for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index++) {
    const a = ring[index];
    const b = ring[previous];
    if (a[1] > latitude !== b[1] > latitude && longitude < ((b[0] - a[0]) * (latitude - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

function geometryContains(geometry: Polygon | MultiPolygon, longitude: number, latitude: number): boolean {
  for (const polygon of polygonsOf(geometry)) {
    if (!ringContains(polygon[0], longitude, latitude)) continue;
    let inHole = false;
    for (let hole = 1; hole < polygon.length && !inHole; hole++) inHole = ringContains(polygon[hole], longitude, latitude);
    if (!inHole) return true;
  }
  return false;
}

/** Copy of the points with longitudes made continuous; the input itself when it never jumps across the antimeridian. */
function unwrapPoints(points: Position[]): Position[] {
  for (let index = 1; index < points.length; index++) {
    if (Math.abs(points[index][0] - points[index - 1][0]) <= 180) continue;
    const unwrapped = points.slice(0, index);
    for (let rest = index; rest < points.length; rest++) {
      unwrapped.push([unwrapLongitude(points[rest][0], unwrapped[rest - 1][0]), points[rest][1]]);
    }
    return unwrapped;
  }
  return points;
}

/**
 * The atlas stores rings the spherical way: Russia and Fiji run across the antimeridian, and Antarctica is a ring
 * around the pole. Drawn as flat coordinates those become bands around the whole world, so they are rewritten here:
 * crossing rings continue past +-180, and a ring circling a pole is closed along that pole.
 */
function planarGeometry(geometry: Polygon | MultiPolygon): Polygon | MultiPolygon {
  const polygons: Position[][][] = [];
  for (const polygon of polygonsOf(geometry)) {
    const rings: Position[][] = [];
    for (const ring of polygon) {
      const unwrapped = unwrapPoints(ring);
      const first = unwrapped[0];
      const last = unwrapped[unwrapped.length - 1];
      if (Math.abs(last[0] - first[0]) < 180) {
        rings.push(unwrapped);
        continue;
      }
      let south = Infinity;
      let north = -Infinity;
      for (const point of unwrapped) {
        if (point[1] < south) south = point[1];
        if (point[1] > north) north = point[1];
      }
      // A ring that only traces the pole has no area of its own.
      if (north - south < 0.01) continue;
      const pole = south + north < 0 ? -90 : 90;
      rings.push([...unwrapped, [last[0], pole], [first[0], pole], first]);
    }
    if (rings.length > 0) polygons.push(rings);
  }
  return geometry.type === 'Polygon' && polygons.length === 1 ? { type: 'Polygon', coordinates: polygons[0] } : { type: 'MultiPolygon', coordinates: polygons };
}

/** Removes the atlas's own cuts (along the antimeridian and the south pole) from a border mesh and makes the rest continuous. */
function planarLines(mesh: MultiLineString): Feature<MultiLineString> {
  const onCut = (point: Position) => Math.abs(point[0]) > 179.99 || point[1] < -89.9;
  const lines: Position[][] = [];
  for (const line of mesh.coordinates) {
    let current: Position[] = [];
    for (let index = 0; index < line.length; index++) {
      if (index > 0 && onCut(line[index - 1]) && onCut(line[index])) {
        if (current.length > 1) lines.push(unwrapPoints(current));
        current = [];
      }
      current.push(line[index]);
    }
    if (current.length > 1) lines.push(unwrapPoints(current));
  }
  return { type: 'Feature', properties: {}, geometry: { type: 'MultiLineString', coordinates: lines } };
}
