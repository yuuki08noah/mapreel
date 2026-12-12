import type {
  ColorReliefLayerSpecification,
  ExpressionSpecification,
  HillshadeLayerSpecification,
  LineLayerSpecification,
  SkySpecification,
  SourceSpecification,
  StyleSpecification,
  SymbolLayerSpecification,
} from 'maplibre-gl';
import type { MapStyleId } from '../core/types';
import { loadCountryAtlas, type CountryAtlas } from './countries';

export const GLYPHS_URL = 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf';
/** Font stacks the glyph server provides. */
export const FONT_REGULAR = ['Noto Sans Regular'];
export const FONT_BOLD = ['Noto Sans Bold'];
/** Korean, Japanese and Chinese glyphs are drawn in the browser with this family instead of being downloaded. */
export const LOCAL_IDEOGRAPH_FONT_FAMILY = "'Noto Sans KR Variable', 'Apple SD Gothic Neo', 'Malgun Gothic', 'Noto Sans KR', sans-serif";

const OPENFREEMAP_STYLES = 'https://tiles.openfreemap.org/styles/';
export const OPENFREEMAP_TILES = 'https://tiles.openfreemap.org/planet';
/** A basemap that has not answered by then is given up on, and the offline style is used instead. */
const STYLE_REQUEST_TIMEOUT_MS = 15000;
const SATELLITE_TILES = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
const TERRARIUM_TILES = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
const TERRAIN_ATTRIBUTION = '<a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md" target="_blank">Mapzen Terrain</a>';

export const COUNTRIES_SOURCE = 'countries';
export const TERRAIN_SOURCE = 'terrain-dem';
export const HILLSHADE_SOURCE = 'hillshade-dem';
export const TERRAIN_EXAGGERATION = 1.3;

export interface AtlasPalette {
  ocean: string;
  shallows: string | null;
  land: string;
  border: string;
  coast: string;
  countryLabel: string;
  cityLabel: string;
}

export interface StylePalette {
  atlas: AtlasPalette | null;
  /** Colour behind the globe and of the halo around it, 0..1 sRGB. */
  space: readonly [number, number, number];
  glow: readonly [number, number, number];
  label: { color: string; halo: string };
  /** Soft line under the route for legibility. `color: null` glows in the route colour instead of a fixed shade. */
  casing: { color: string | null; opacity: number; blur: number; extraWidth: number };
  /** Opacity of the visited-country fill over this basemap. */
  visitedOpacity: number;
  /** Zoom range over which the visited-country fill fades out; null keeps it at every zoom. */
  visitedFade: readonly [from: number, to: number] | null;
  /** How elevation is drawn when relief is on; null draws none. */
  relief: Pick<HillshadeLayerSpecification, 'type' | 'paint'> | Pick<ColorReliefLayerSpecification, 'type' | 'paint'> | null;
  sky: SkySpecification;
}

export interface BaseStyle {
  id: MapStyleId;
  /** Shared and cached: treat as immutable. */
  style: StyleSpecification;
  palette: StylePalette;
  /** Layer the visited-country fill goes directly under; null when the style has no country fill. */
  countryFillBeforeId: string | null;
  /** Layer relief goes directly under; null draws no relief. */
  reliefBeforeId: string | null;
  /** Relief is part of the look even without 3D terrain. */
  reliefAlwaysOn: boolean;
  /** Loaded when the style draws countries from the bundled atlas. */
  atlas: CountryAtlas | null;
}

// MapLibre's own atmosphere hazes the lit half of the globe; the halo is drawn by SpaceBackdrop instead.
const ATMOSPHERE_BLEND = 0;

const DAY_SKY: SkySpecification = {
  'sky-color': '#7fb9f2',
  'horizon-color': '#e6f2fb',
  'fog-color': '#eef4f8',
  'sky-horizon-blend': 0.7,
  'horizon-fog-blend': 0.75,
  'fog-ground-blend': 0.55,
  'atmosphere-blend': ATMOSPHERE_BLEND,
};

const NIGHT_SKY: SkySpecification = {
  'sky-color': '#0a1226',
  'horizon-color': '#26365c',
  'fog-color': '#141b2c',
  'sky-horizon-blend': 0.7,
  'horizon-fog-blend': 0.75,
  'fog-ground-blend': 0.55,
  'atmosphere-blend': ATMOSPHERE_BLEND,
};

const DARK_INK = '#141a2a';
const SOFT_SHADOW_CASING = { color: '#0c1222', opacity: 0.22, blur: 2.5, extraWidth: 4 };
/** The visited-country fill is drawn from a coarse world atlas: an overview cue that bows out before a close-up turns it into a blob. */
const VISITED_FADE = [4, 5.5] as const;

export const CLASSIC = {
  ocean: '#9fd0ee',
  shallows: '#c9e7f8',
  land: '#f5f0e6',
  border: '#cdc3b1',
  coast: '#9db9c9',
  countryLabel: '#857b6a',
  cityLabel: '#5f574b',
};

/** Shared anchors for the atlas basemaps and their close-up detail. */
export const CLASSIC_LAYER = {
  borders: 'country-borders',
  coastline: 'coastline',
  labels: 'country-labels',
} as const;

/** Detail tiles are requested half a zoom level before their layers appear. */
export const CLASSIC_DETAIL_SOURCE = 'classic-detail';
export const CLASSIC_DETAIL_MIN_ZOOM = 4.5;

/** How every OpenMapTiles basemap writes a place name: Latin and local spelling together where they differ. */
export const OPEN_MAP_TILES_NAME: ExpressionSpecification = [
  'case',
  ['has', 'name:nonlatin'],
  ['concat', ['get', 'name:latin'], '\n', ['get', 'name:nonlatin']],
  ['coalesce', ['get', 'name_en'], ['get', 'name']],
];

function hillshade(shadow: string, highlight: string, accent: string, exaggeration: number): StylePalette['relief'] {
  return {
    type: 'hillshade',
    paint: {
      'hillshade-shadow-color': shadow,
      'hillshade-highlight-color': highlight,
      'hillshade-accent-color': accent,
      'hillshade-exaggeration': exaggeration,
      // Anchored to the map so shadows do not swing around while the camera rotates.
      'hillshade-illumination-anchor': 'map',
    },
  };
}

/**
 * The classic style has no water layer to hide the sea floor that the elevation tiles also contain, so instead of
 * slope shading it tints land by height: nothing at sea level and below, darker uplands, pale summits.
 */
const HEIGHT_TINT: StylePalette['relief'] = {
  type: 'color-relief',
  paint: {
    'color-relief-color': [
      'interpolate',
      ['linear'],
      ['elevation'],
      0,
      'rgba(120, 100, 70, 0)',
      250,
      'rgba(120, 100, 70, 0.05)',
      1200,
      'rgba(112, 90, 62, 0.24)',
      2600,
      'rgba(98, 78, 58, 0.4)',
      4200,
      'rgba(255, 255, 255, 0.55)',
      6500,
      'rgba(255, 255, 255, 0.8)',
    ],
  },
};

const PALETTES: Record<MapStyleId, StylePalette> = {
  classic: {
    atlas: CLASSIC,
    space: [0.035, 0.055, 0.13],
    glow: [0.5, 0.78, 1],
    label: { color: DARK_INK, halo: '#ffffff' },
    casing: SOFT_SHADOW_CASING,
    // A tint, not a paint job: over the atlas's own land the fill is all there is to see.
    visitedOpacity: 0.4,
    visitedFade: VISITED_FADE,
    relief: HEIGHT_TINT,
    sky: DAY_SKY,
  },
  light: {
    atlas: {
      ocean: '#dce6eb',
      shallows: null,
      land: '#f0f0ec',
      border: '#c5cbc9',
      coast: '#b5c6cd',
      countryLabel: '#6f797c',
      cityLabel: '#505c62',
    },
    space: [0.035, 0.055, 0.13],
    glow: [0.5, 0.78, 1],
    label: { color: DARK_INK, halo: '#ffffff' },
    casing: SOFT_SHADOW_CASING,
    visitedOpacity: 0.22,
    visitedFade: VISITED_FADE,
    relief: null,
    sky: DAY_SKY,
  },
  dark: {
    atlas: {
      ocean: '#0c1722',
      shallows: null,
      land: '#232a32',
      border: '#3a444e',
      coast: '#334550',
      countryLabel: '#a7b1bb',
      cityLabel: '#c0c9d1',
    },
    space: [0.012, 0.018, 0.03],
    glow: [0.25, 0.4, 0.56],
    label: { color: '#edf0f3', halo: '#101821' },
    casing: { color: null, opacity: 0.3, blur: 5, extraWidth: 8 },
    visitedOpacity: 0.18,
    visitedFade: VISITED_FADE,
    relief: null,
    sky: NIGHT_SKY,
  },
  liberty: {
    atlas: null,
    space: [0.035, 0.055, 0.13],
    glow: [0.5, 0.78, 1],
    label: { color: DARK_INK, halo: '#ffffff' },
    casing: SOFT_SHADOW_CASING,
    visitedOpacity: 0.4,
    visitedFade: null,
    relief: hillshade('#5b5142', '#ffffff', '#7a6f5c', 0.34),
    sky: DAY_SKY,
  },
  satellite: {
    atlas: null,
    space: [0.008, 0.012, 0.024],
    glow: [0.42, 0.7, 1],
    label: { color: '#ffffff', halo: 'rgba(6, 10, 18, 0.85)' },
    casing: { color: '#05080f', opacity: 0.5, blur: 2, extraWidth: 4.5 },
    visitedOpacity: 0.3,
    visitedFade: null,
    relief: null,
    sky: DAY_SKY,
  },
  outdoor: {
    atlas: null,
    space: [0.035, 0.055, 0.13],
    glow: [0.5, 0.78, 1],
    label: { color: DARK_INK, halo: '#ffffff' },
    casing: SOFT_SHADOW_CASING,
    visitedOpacity: 0.4,
    visitedFade: null,
    relief: hillshade('#5d5443', '#fffdf5', '#7b705b', 0.3),
    sky: DAY_SKY,
  },
};

/** Elevation sources every composed style carries; they load tiles only while terrain or relief uses them. */
export function elevationSources(): Record<string, SourceSpecification> {
  const dem = (): SourceSpecification => ({
    type: 'raster-dem',
    tiles: [TERRARIUM_TILES],
    encoding: 'terrarium',
    tileSize: 256,
    maxzoom: 14,
    attribution: TERRAIN_ATTRIBUTION,
  });
  // Separate sources: sharing one between terrain and hillshade makes MapLibre resample the terrain mesh.
  return { [TERRAIN_SOURCE]: dem(), [HILLSHADE_SOURCE]: dem() };
}

function atlasStyle(atlas: CountryAtlas, colors: AtlasPalette): StyleSpecification {
  return {
    version: 8,
    name: 'Mapreel Atlas',
    glyphs: GLYPHS_URL,
    sources: {
      [COUNTRIES_SOURCE]: { type: 'geojson', data: atlas.shapes, attribution: 'Natural Earth' },
      'country-borders': { type: 'geojson', data: atlas.borders },
      'country-coast': { type: 'geojson', data: atlas.coastline },
      'country-labels': { type: 'geojson', data: atlas.labels },
    },
    layers: [
      { id: 'ocean', type: 'background', paint: { 'background-color': colors.ocean } },
      ...(colors.shallows ? [{
        id: 'shallows',
        type: 'line',
        source: 'country-coast',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': colors.shallows,
          'line-width': ['interpolate', ['exponential', 1.6], ['zoom'], 0, 3, 4, 10, 8, 26],
          'line-blur': ['interpolate', ['exponential', 1.6], ['zoom'], 0, 3, 4, 9, 8, 22],
          'line-opacity': 0.85,
        },
      } satisfies LineLayerSpecification] : []),
      { id: 'country-land', type: 'fill', source: COUNTRIES_SOURCE, paint: { 'fill-color': colors.land } },
      {
        id: CLASSIC_LAYER.borders,
        type: 'line',
        source: 'country-borders',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': colors.border, 'line-width': ['interpolate', ['linear'], ['zoom'], 0, 0.5, 4, 0.9, 8, colors.shallows ? 1.6 : 1] },
      },
      {
        id: CLASSIC_LAYER.coastline,
        type: 'line',
        source: 'country-coast',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': colors.coast, 'line-width': ['interpolate', ['linear'], ['zoom'], 0, 0.5, 4, 0.8, 8, colors.shallows ? 1.3 : 0.9] },
      },
      {
        id: CLASSIC_LAYER.labels,
        type: 'symbol',
        source: 'country-labels',
        filter: ['>=', ['zoom'], ['get', 'minZoom']],
        layout: {
          'text-field': ['get', 'name'],
          'text-font': FONT_REGULAR,
          'text-size': ['interpolate', ['linear'], ['zoom'], 1, ['*', ['get', 'size'], 0.86], 5, ['*', ['get', 'size'], 1.25]],
          'text-letter-spacing': 0.08,
          'text-max-width': 7,
          'text-padding': 6,
          'symbol-sort-key': ['get', 'priority'],
        },
        paint: { 'text-color': colors.countryLabel, 'text-halo-color': colors.land, 'text-halo-width': 1.2 },
      },
    ],
  };
}

function satelliteStyle(): StyleSpecification {
  const placeName: SymbolLayerSpecification['layout'] = { 'text-field': OPEN_MAP_TILES_NAME, 'text-max-width': 8 };
  const placePaint = { 'text-color': '#ffffff', 'text-halo-color': 'rgba(6, 10, 18, 0.8)', 'text-halo-width': 1.3, 'text-halo-blur': 0.4 };
  return {
    version: 8,
    name: 'Mapreel Satellite',
    glyphs: GLYPHS_URL,
    sources: {
      satellite: {
        type: 'raster',
        tiles: [SATELLITE_TILES],
        tileSize: 256,
        maxzoom: 18,
        attribution: 'Imagery &copy; <a href="https://www.esri.com/" target="_blank">Esri</a>, Maxar, Earthstar Geographics',
      },
      openmaptiles: { type: 'vector', url: OPENFREEMAP_TILES },
    },
    layers: [
      { id: 'backdrop', type: 'background', paint: { 'background-color': '#0b1a2b' } },
      { id: 'imagery', type: 'raster', source: 'satellite', paint: { 'raster-fade-duration': 0, 'raster-saturation': 0.08, 'raster-contrast': 0.04 } },
      {
        id: 'boundary-state',
        type: 'line',
        source: 'openmaptiles',
        'source-layer': 'boundary',
        minzoom: 4,
        filter: ['all', ['==', ['get', 'admin_level'], 4], ['!=', ['get', 'maritime'], 1]],
        paint: { 'line-color': '#ffffff', 'line-opacity': 0.28, 'line-width': 0.8, 'line-dasharray': [3, 2] },
      },
      {
        id: 'boundary-country',
        type: 'line',
        source: 'openmaptiles',
        'source-layer': 'boundary',
        filter: ['all', ['==', ['get', 'admin_level'], 2], ['!=', ['get', 'maritime'], 1]],
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': '#ffffff', 'line-opacity': 0.55, 'line-width': ['interpolate', ['linear'], ['zoom'], 1, 0.6, 6, 1.2, 12, 2] },
      },
      {
        id: 'place-town',
        type: 'symbol',
        source: 'openmaptiles',
        'source-layer': 'place',
        minzoom: 8,
        filter: ['==', ['get', 'class'], 'town'],
        layout: { ...placeName, 'text-font': FONT_REGULAR, 'text-size': ['interpolate', ['linear'], ['zoom'], 8, 11, 13, 14] },
        paint: placePaint,
      },
      {
        id: 'place-city',
        type: 'symbol',
        source: 'openmaptiles',
        'source-layer': 'place',
        minzoom: 3.5,
        filter: ['==', ['get', 'class'], 'city'],
        layout: {
          ...placeName,
          'text-font': FONT_BOLD,
          'text-size': ['interpolate', ['linear'], ['zoom'], 4, 11, 8, 14, 12, 18],
          'symbol-sort-key': ['get', 'rank'],
        },
        paint: placePaint,
      },
      {
        id: 'place-country',
        type: 'symbol',
        source: 'openmaptiles',
        'source-layer': 'place',
        maxzoom: 7,
        filter: ['==', ['get', 'class'], 'country'],
        layout: {
          ...placeName,
          'text-font': FONT_BOLD,
          'text-size': ['interpolate', ['linear'], ['zoom'], 1, 10, 5, 16],
          'text-letter-spacing': 0.06,
          'symbol-sort-key': ['get', 'rank'],
        },
        paint: placePaint,
      },
    ],
  };
}

const remoteStyles = new Map<string, Promise<StyleSpecification>>();

function fetchOpenFreeMapStyle(name: string): Promise<StyleSpecification> {
  let request = remoteStyles.get(name);
  if (!request) {
    request = fetch(OPENFREEMAP_STYLES + name, { signal: AbortSignal.timeout(STYLE_REQUEST_TIMEOUT_MS) })
      .then((response) => {
        if (!response.ok) throw new Error(`style "${name}" request failed: ${response.status}`);
        return response.json() as Promise<StyleSpecification>;
      })
      .then((style) => ({
        ...style,
        // Raster layers cross-fade for 300 ms by default, which would hold every exported frame back.
        layers: style.layers.map((layer) => (layer.type === 'raster' ? { ...layer, paint: { ...layer.paint, 'raster-fade-duration': 0 } } : layer)),
      }));
    remoteStyles.set(name, request);
    request.catch(() => remoteStyles.delete(name));
  }
  return request;
}

/** First fill layer of the basemap's water: country fill and relief sit under it so the sea stays clean. */
function waterLayerId(style: StyleSpecification): string | null {
  for (const layer of style.layers) {
    if (layer.type === 'fill' && layer['source-layer'] === 'water') return layer.id;
  }
  return null;
}

/** Builds or downloads the basemap for a style id. Rejects when a remote style cannot be fetched. */
export async function loadBaseStyle(id: MapStyleId): Promise<BaseStyle> {
  const palette = PALETTES[id];
  if (palette.atlas) {
    const atlas = await loadCountryAtlas();
    return { id, style: atlasStyle(atlas, palette.atlas), palette, countryFillBeforeId: CLASSIC_LAYER.borders, reliefBeforeId: CLASSIC_LAYER.borders, reliefAlwaysOn: false, atlas };
  }
  if (id === 'satellite') {
    return { id, style: satelliteStyle(), palette, countryFillBeforeId: null, reliefBeforeId: null, reliefAlwaysOn: false, atlas: null };
  }
  const style = await fetchOpenFreeMapStyle('liberty');
  const water = waterLayerId(style);
  return { id, style, palette, countryFillBeforeId: null, reliefBeforeId: water, reliefAlwaysOn: id === 'outdoor', atlas: null };
}
