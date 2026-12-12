import type { Film, MapStyleId } from '../core/types';

const OPEN_STREET_MAP = '© OpenStreetMap';
const OPEN_FREE_MAP = `${OPEN_STREET_MAP} · OpenMapTiles · OpenFreeMap`;

/** Atlas basemaps also show OpenStreetMap detail close up. */
const BASEMAP_CREDIT: Record<MapStyleId, string> = {
  classic: `Natural Earth · ${OPEN_STREET_MAP}`,
  light: `Natural Earth · ${OPEN_FREE_MAP}`,
  dark: `Natural Earth · ${OPEN_FREE_MAP}`,
  liberty: OPEN_FREE_MAP,
  outdoor: OPEN_FREE_MAP,
  satellite: `Esri, Maxar, Earthstar Geographics · ${OPEN_STREET_MAP}`,
};

const ELEVATION_CREDIT = 'Mapzen';
/** Boat legs follow the bundled Eurostat MARNET sea lanes (src/services/searoute). */
const SEA_LANE_CREDIT = 'Eurostat';

/** One plain-text line crediting every data source the film's map can show; safe to burn into exported video. */
export function attributionFor(film: Pick<Film, 'settings' | 'legs'>): string {
  const { settings } = film;
  let credit = BASEMAP_CREDIT[settings.style] ?? OPEN_FREE_MAP;
  if (settings.terrain3d || settings.style === 'outdoor') credit += ` · ${ELEVATION_CREDIT}`;
  if (film.legs.some((leg) => leg.mode === 'sea')) credit += ` · ${SEA_LANE_CREDIT}`;
  return credit;
}
