import type { FilmSettings, MapStyleId } from '../core/types';

const OPEN_STREET_MAP = '© OpenStreetMap';
const OPEN_FREE_MAP = `${OPEN_STREET_MAP} · OpenMapTiles · OpenFreeMap`;

/** Classic draws OpenStreetMap detail once the camera is close, so it is credited as well. */
const BASEMAP_CREDIT: Record<MapStyleId, string> = {
  classic: `Natural Earth · ${OPEN_STREET_MAP}`,
  light: OPEN_FREE_MAP,
  dark: OPEN_FREE_MAP,
  liberty: OPEN_FREE_MAP,
  outdoor: OPEN_FREE_MAP,
  satellite: `Esri, Maxar, Earthstar Geographics · ${OPEN_STREET_MAP}`,
};

const ELEVATION_CREDIT = 'Mapzen';

/** One plain-text line crediting every data source the film's map can show; safe to burn into exported video. */
export function attributionFor(settings: FilmSettings): string {
  const basemap = BASEMAP_CREDIT[settings.style] ?? OPEN_FREE_MAP;
  const usesElevation = settings.terrain3d || settings.style === 'outdoor';
  return usesElevation ? `${basemap} · ${ELEVATION_CREDIT}` : basemap;
}
