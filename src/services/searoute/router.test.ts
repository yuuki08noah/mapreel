import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import type { LngLat } from '../../core/types';
import { landIndexFromTopology, type LandIndex, type LandTopology } from './land';
import network from './network.json';
import { SeaRouter } from './router';
import { haversineKm } from './waterGrid';

const readTopology = (name: string): LandTopology => JSON.parse(readFileSync(`node_modules/world-atlas/${name}`, 'utf8')) as LandTopology;

/** City centres as the place search gives them. */
const BUSAN: LngLat = [129.0081, 35.097];
const JEJU: LngLat = [126.5219, 33.5101];
const MOKPO: LngLat = [126.3958, 34.8068];
const FUKUOKA: LngLat = [130.4081, 33.597];
const INCHEON: LngLat = [126.6403, 37.4781];
const QINGDAO: LngLat = [120.3281, 36.0919];
const NAPLES: LngLat = [14.2431, 40.842];
const CAPRI: LngLat = [14.2284, 40.5488];
const PIRAEUS: LngLat = [23.7, 37.95];
const SANTORINI: LngLat = [25.4315, 36.4166];
const ROTTERDAM: LngLat = [4.478, 51.9219];
const SINGAPORE: LngLat = [103.8539, 1.295];
/** The port of Los Angeles at San Pedro; the city centre lies 30 km inland. */
const PORT_OF_LOS_ANGELES: LngLat = [-118.27, 33.74];

/** Waterways the 50m land map paints over: [west, south, east, north]. */
const WATERWAYS_DRAWN_AS_LAND: ReadonlyArray<readonly [number, number, number, number]> = [
  [32.2, 29.85, 32.65, 31.35], // Suez Canal
  [3.95, 51.6, 4.7, 52.0], // Rhine–Meuse delta below Rotterdam
];
const SAMPLE_KM = 5;
/** Getting from a city centre to the water may cross this much of the coast. */
const END_ALLOWANCE_KM = 15;

let router: SeaRouter;
let checkLand: LandIndex;

beforeAll(() => {
  router = new SeaRouter(network, landIndexFromTopology(readTopology('countries-50m.json')));
  checkLand = landIndexFromTopology(readTopology('land-50m.json'));
});

/** Points every SAMPLE_KM along the path that Natural Earth's 50m land map puts on land, away from the ends and the waterways it paints over. */
function pointsOnLand(path: readonly LngLat[]): LngLat[] {
  let totalKm = 0;
  for (let index = 1; index < path.length; index++) totalKm += haversineKm(path[index - 1], path[index]);
  const found: LngLat[] = [];
  let travelledKm = 0;
  for (let index = 1; index < path.length; index++) {
    const from = path[index - 1];
    const to = path[index];
    const stepKm = haversineKm(from, to);
    const samples = Math.max(1, Math.ceil(stepKm / SAMPLE_KM));
    for (let sample = 0; sample < samples; sample++) {
      const fraction = sample / samples;
      const alongKm = travelledKm + stepKm * fraction;
      if (alongKm < END_ALLOWANCE_KM || alongKm > totalKm - END_ALLOWANCE_KM) continue;
      const point: LngLat = [from[0] + (to[0] - from[0]) * fraction, from[1] + (to[1] - from[1]) * fraction];
      const longitude = point[0] - 360 * Math.round(point[0] / 360);
      const inWaterway = WATERWAYS_DRAWN_AS_LAND.some(([west, south, east, north]) => longitude >= west && longitude <= east && point[1] >= south && point[1] <= north);
      if (!inWaterway && checkLand.isLand(point)) found.push(point);
    }
    travelledKm += stepKm;
  }
  return found;
}

describe('SeaRouter', () => {
  it.each([
    ['부산 → 제주', BUSAN, JEJU],
    ['목포 → 제주', MOKPO, JEJU],
    ['부산 → 후쿠오카', BUSAN, FUKUOKA],
    ['인천 → 칭다오', INCHEON, QINGDAO],
    ['Naples → Capri', NAPLES, CAPRI],
    ['Piraeus → Santorini', PIRAEUS, SANTORINI],
    ['Busan → Los Angeles', BUSAN, PORT_OF_LOS_ANGELES],
    ['Rotterdam → Singapore', ROTTERDAM, SINGAPORE],
  ])('keeps %s off land beyond the way out of port', (_name, from, to) => {
    const path = router.route(from, to) as LngLat[];
    expect(path[0]).toEqual(from);
    expect(path[path.length - 1]).toEqual([to[0] + 360 * Math.round((path[path.length - 1][0] - to[0]) / 360), to[1]]);
    expect(pointsOnLand(path)).toEqual([]);
  });

  it('keeps longitudes continuous across the antimeridian, both ways', () => {
    const eastward = router.route(BUSAN, PORT_OF_LOS_ANGELES) as LngLat[];
    const westward = router.route(PORT_OF_LOS_ANGELES, BUSAN) as LngLat[];
    for (const path of [eastward, westward]) {
      for (let index = 1; index < path.length; index++) expect(Math.abs(path[index][0] - path[index - 1][0])).toBeLessThan(5);
    }
    expect(eastward[eastward.length - 1]).toEqual([PORT_OF_LOS_ANGELES[0] + 360, PORT_OF_LOS_ANGELES[1]]);
    expect(westward[westward.length - 1]).toEqual([BUSAN[0] - 360, BUSAN[1]]);
  });

  it('goes the short way through Suez from Rotterdam to Singapore, not round Africa', () => {
    const path = router.route(ROTTERDAM, SINGAPORE) as LngLat[];
    let lengthKm = 0;
    for (let index = 1; index < path.length; index++) lengthKm += haversineKm(path[index - 1], path[index]);
    expect(lengthKm).toBeLessThan(17_000);
    expect(path.some(([longitude, latitude]) => longitude > 32.2 && longitude < 32.65 && latitude > 29.85 && latitude < 31.35)).toBe(true);
  });
});
