import type { FeatureCollection } from 'geojson';
import type { ExpressionSpecification, LayerSpecification, MapLibreMap, StyleSpecification, SymbolLayerSpecification } from 'maplibre-gl';
import type { FilmSettings } from '../core/types';
import { localizedLayer } from './labelLanguage';
import { PHOTO_MARKER_BOTTOM_GAP } from './photoMarker';
import {
  COUNTRIES_SOURCE,
  FONT_BOLD,
  HILLSHADE_SOURCE,
  TERRAIN_EXAGGERATION,
  TERRAIN_SOURCE,
  elevationSources,
  type BaseStyle,
  type StylePalette,
} from './styles';

export const ROUTE_SOURCE = 'route';
/** Committed pieces of the leg being drawn; grows a piece at a time so long legs are never re-sent whole. */
export const TRAIL_SOURCE = 'route-trail';
/** The stretch behind the moving tip; replaced as it grows. */
export const LIVE_SOURCE = 'route-live';
export const STOPS_SOURCE = 'stops';
export const PHOTOS_SOURCE = 'stop-photos';
/** The vehicle as a map point; only filled while the custom vehicle layer is not used. */
export const VEHICLE_SOURCE = 'vehicle-point';

export const LAYER = {
  countryVisited: 'country-visited',
  relief: 'relief',
  routeCasing: 'route-casing',
  trailCasing: 'route-trail-casing',
  liveCasing: 'route-live-casing',
  routeLine: 'route-line',
  trailLine: 'route-trail-line',
  liveLine: 'route-live-line',
  stopPoints: 'stop-points',
  /** Custom layers, added by the scene after the style loads: they cannot be part of a style document. */
  liveTip: 'route-live-tip',
  vehicle: 'vehicle',
  /** Plain stand-in for the custom vehicle layer. */
  vehicleIcon: 'vehicle-icon',
  stopPhotos: 'stop-photos',
  stopFlags: 'stop-flags',
  stopLabels: 'stop-labels',
  activeStopLabel: 'stop-label-active',
} as const;

/** Layers a click may hit to select a stop, topmost first. */
export const STOP_HIT_LAYERS = [LAYER.activeStopLabel, LAYER.stopFlags, LAYER.stopLabels, LAYER.stopPhotos, LAYER.stopPoints];

/** Style-level state the stop layers filter on; changing it re-filters them without touching their data. */
export const STATE_REACHED_STOPS = 'reachedStops';
export const STATE_ACTIVE_STOP = 'activeStop';

export const EMPTY_COLLECTION: FeatureCollection = { type: 'FeatureCollection', features: [] };

const STOP_STROKE = '#141a2a';
const DASH_PATTERN = [1.4, 2.1];
/** Live line features carrying this `part` repeat the newest trail piece until the map has loaded it. */
export const OVERLAP_PART = 'overlap';
export const TERRAIN_SPEC = { source: TERRAIN_SOURCE, exaggeration: TERRAIN_EXAGGERATION };

const isDone: ExpressionSpecification = ['boolean', ['feature-state', 'done'], false];
const isVisited: ExpressionSpecification = ['boolean', ['feature-state', 'visited'], false];
const isReached: ExpressionSpecification = ['<', ['get', 'index'], ['global-state', STATE_REACHED_STOPS]];
const isActive: ExpressionSpecification = ['==', ['get', 'index'], ['global-state', STATE_ACTIVE_STOP]];
const isLine: ExpressionSpecification = ['==', ['geometry-type'], 'LineString'];

export function reliefVisible(base: BaseStyle, settings: FilmSettings): boolean {
  return base.reliefBeforeId !== null && base.palette.relief !== null && (base.reliefAlwaysOn || settings.terrain3d);
}

export function countryFillVisible(base: BaseStyle, settings: FilmSettings): boolean {
  return base.countryFillBeforeId !== null && settings.countryFill;
}

function visibility(visible: boolean): 'visible' | 'none' {
  return visible ? 'visible' : 'none';
}

/** Fill opacity of the country layer: the palette's opacity for countries marked visited, fading out where it says. */
export function visitedFillOpacity(palette: StylePalette): ExpressionSpecification {
  const visited: ExpressionSpecification = ['case', isVisited, palette.visitedOpacity, 0];
  const fade = palette.visitedFade;
  return fade ? ['interpolate', ['linear'], ['zoom'], fade[0], visited, fade[1], 0] : visited;
}

function casingColor(palette: StylePalette, settings: FilmSettings): string {
  return palette.casing.color ?? settings.lineColor;
}

function casingOpacity(palette: StylePalette, settings: FilmSettings): number {
  return settings.lineStyle === 'dashed' ? 0 : palette.casing.opacity;
}

function routeLayers(palette: StylePalette, settings: FilmSettings): LayerSpecification[] {
  const dashed = settings.lineStyle === 'dashed';
  const layout = { 'line-cap': 'round', 'line-join': 'round' } as const;
  const casingPaint = {
    'line-color': casingColor(palette, settings),
    'line-width': settings.lineWidth + palette.casing.extraWidth,
    'line-blur': palette.casing.blur,
  };
  const linePaint = {
    'line-color': settings.lineColor,
    'line-width': settings.lineWidth,
    ...(dashed ? { 'line-dasharray': DASH_PATTERN } : null),
  };
  const opacity = casingOpacity(palette, settings);
  // The overlap stretch is also in the trail; its casing is translucent, so drawing it twice would show.
  const isFreshLine: ExpressionSpecification = ['all', isLine, ['!=', ['get', 'part'], OVERLAP_PART]];
  return [
    { id: LAYER.routeCasing, type: 'line', source: ROUTE_SOURCE, layout, paint: { ...casingPaint, 'line-opacity': ['case', isDone, opacity, 0] } },
    { id: LAYER.trailCasing, type: 'line', source: TRAIL_SOURCE, layout, paint: { ...casingPaint, 'line-opacity': opacity } },
    { id: LAYER.liveCasing, type: 'line', source: LIVE_SOURCE, filter: isFreshLine, layout, paint: { ...casingPaint, 'line-opacity': opacity } },
    { id: LAYER.routeLine, type: 'line', source: ROUTE_SOURCE, layout, paint: { ...linePaint, 'line-opacity': ['case', isDone, 1, 0] } },
    { id: LAYER.trailLine, type: 'line', source: TRAIL_SOURCE, layout, paint: linePaint },
    { id: LAYER.liveLine, type: 'line', source: LIVE_SOURCE, filter: isLine, layout, paint: linePaint },
  ];
}

function stopLayers(palette: StylePalette, settings: FilmSettings): LayerSpecification[] {
  const labelLayout: SymbolLayerSpecification['layout'] = {
    'text-field': ['get', 'name'],
    'text-font': FONT_BOLD,
    'text-anchor': 'top',
    'text-offset': [0, 0.72],
    'text-max-width': 9,
    'text-padding': 3,
    visibility: visibility(settings.showLabels),
  };
  const labelPaint = { 'text-color': palette.label.color, 'text-halo-color': palette.label.halo, 'text-halo-width': 1.7, 'text-halo-blur': 0.4 };
  return [
    {
      id: LAYER.stopPoints,
      type: 'circle',
      source: STOPS_SOURCE,
      filter: isReached,
      paint: {
        'circle-radius': ['case', isActive, 6.5, 5],
        'circle-color': settings.pointColor,
        'circle-stroke-color': STOP_STROKE,
        'circle-stroke-width': 2,
      },
    },
    {
      id: LAYER.vehicleIcon,
      type: 'symbol',
      source: VEHICLE_SOURCE,
      layout: {
        'icon-image': ['get', 'image'],
        'icon-rotate': ['get', 'bearing'],
        'icon-size': ['get', 'size'],
        'icon-rotation-alignment': 'map',
        'icon-pitch-alignment': 'map',
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
      },
    },
    {
      id: LAYER.stopPhotos,
      type: 'symbol',
      source: PHOTOS_SOURCE,
      filter: isReached,
      layout: {
        'icon-image': ['get', 'image'],
        'icon-anchor': 'bottom',
        'icon-offset': [0, PHOTO_MARKER_BOTTOM_GAP - 9],
        'icon-allow-overlap': true,
      },
    },
    {
      id: LAYER.stopLabels,
      type: 'symbol',
      source: STOPS_SOURCE,
      filter: ['all', isReached, ['!', isActive]],
      layout: { ...labelLayout, 'text-size': 13.5 },
      paint: labelPaint,
    },
    {
      id: LAYER.stopFlags,
      type: 'symbol',
      source: STOPS_SOURCE,
      filter: ['all', isReached, ['has', 'flag']],
      layout: {
        'icon-image': ['get', 'flag'],
        'icon-anchor': 'bottom',
        'icon-offset': ['case', ['get', 'hasPhoto'], ['literal', [46, -10]], ['literal', [0, -10]]],
        'symbol-sort-key': ['-', 0, ['get', 'index']],
        'icon-padding': 1,
      },
    },
    {
      id: LAYER.activeStopLabel,
      type: 'symbol',
      source: STOPS_SOURCE,
      filter: isActive,
      layout: { ...labelLayout, 'text-size': 15, 'text-allow-overlap': true },
      paint: labelPaint,
    },
  ];
}

function insertBefore(layers: LayerSpecification[], beforeId: string | null, layer: LayerSpecification): void {
  const index = beforeId === null ? -1 : layers.findIndex((candidate) => candidate.id === beforeId);
  if (index < 0) layers.push(layer);
  else layers.splice(index, 0, layer);
}

export interface SceneData {
  route: FeatureCollection;
  live: FeatureCollection;
  stops: FeatureCollection;
  photos: FeatureCollection;
  vehicle: FeatureCollection;
  /** Country shapes for the visited fill; empty until the atlas has loaded. */
  countries: FeatureCollection;
  reachedStops: number;
  activeStop: number;
}

/** The full style handed to MapLibre: basemap + projection, sky, terrain and every route and stop layer. */
export function composeStyle(base: BaseStyle, settings: FilmSettings, data: SceneData): StyleSpecification {
  const { palette } = base;
  const layers = base.style.layers.map((layer) => localizedLayer(layer, settings.labelLanguage));

  if (base.countryFillBeforeId !== null) {
    insertBefore(layers, base.countryFillBeforeId, {
      id: LAYER.countryVisited,
      type: 'fill',
      source: COUNTRIES_SOURCE,
      layout: { visibility: visibility(settings.countryFill) },
      paint: { 'fill-color': settings.countryFillColor, 'fill-opacity': visitedFillOpacity(palette) },
    });
  }
  if (base.reliefBeforeId !== null && palette.relief) {
    insertBefore(layers, base.reliefBeforeId, {
      ...palette.relief,
      id: LAYER.relief,
      source: HILLSHADE_SOURCE,
      layout: { visibility: visibility(reliefVisible(base, settings)) },
    });
  }
  layers.push(...routeLayers(palette, settings), ...stopLayers(palette, settings));

  return {
    ...base.style,
    projection: { type: settings.projection },
    sky: palette.sky,
    light: { anchor: 'viewport', position: [1.5, 300, 35] },
    terrain: settings.terrain3d ? TERRAIN_SPEC : undefined,
    // Every runtime paint change must land on the very next frame; exports capture frame by frame.
    transition: { duration: 0, delay: 0 },
    state: {
      [STATE_REACHED_STOPS]: { default: data.reachedStops },
      [STATE_ACTIVE_STOP]: { default: data.activeStop },
    },
    sources: {
      ...base.style.sources,
      ...elevationSources(),
      ...(base.countryFillBeforeId !== null && !base.style.sources[COUNTRIES_SOURCE]
        ? { [COUNTRIES_SOURCE]: { type: 'geojson', data: data.countries, attribution: 'Natural Earth' } as const }
        : null),
      [ROUTE_SOURCE]: { type: 'geojson', data: data.route },
      [TRAIL_SOURCE]: { type: 'geojson', data: EMPTY_COLLECTION },
      [LIVE_SOURCE]: { type: 'geojson', data: data.live },
      [STOPS_SOURCE]: { type: 'geojson', data: data.stops },
      [PHOTOS_SOURCE]: { type: 'geojson', data: data.photos },
      [VEHICLE_SOURCE]: { type: 'geojson', data: data.vehicle },
    },
    layers,
  };
}

// Settings changes that only need a paint or layout property, not a new style.

export function applyLineSettings(map: MapLibreMap, palette: StylePalette, settings: FilmSettings): void {
  const dash = settings.lineStyle === 'dashed' ? DASH_PATTERN : undefined;
  const opacity = casingOpacity(palette, settings);
  for (const layerId of [LAYER.routeLine, LAYER.trailLine, LAYER.liveLine]) {
    map.setPaintProperty(layerId, 'line-color', settings.lineColor);
    map.setPaintProperty(layerId, 'line-width', settings.lineWidth);
    map.setPaintProperty(layerId, 'line-dasharray', dash);
  }
  for (const layerId of [LAYER.routeCasing, LAYER.trailCasing, LAYER.liveCasing]) {
    map.setPaintProperty(layerId, 'line-color', casingColor(palette, settings));
    map.setPaintProperty(layerId, 'line-width', settings.lineWidth + palette.casing.extraWidth);
  }
  map.setPaintProperty(LAYER.routeCasing, 'line-opacity', ['case', isDone, opacity, 0]);
  map.setPaintProperty(LAYER.trailCasing, 'line-opacity', opacity);
  map.setPaintProperty(LAYER.liveCasing, 'line-opacity', opacity);
}

export function applyPointColor(map: MapLibreMap, settings: FilmSettings): void {
  map.setPaintProperty(LAYER.stopPoints, 'circle-color', settings.pointColor);
}

export function applyLabelVisibility(map: MapLibreMap, settings: FilmSettings): void {
  for (const layerId of [LAYER.stopLabels, LAYER.activeStopLabel]) map.setLayoutProperty(layerId, 'visibility', visibility(settings.showLabels));
}

export function applyCountryFill(map: MapLibreMap, base: BaseStyle, settings: FilmSettings): void {
  if (!map.getLayer(LAYER.countryVisited)) return;
  map.setLayoutProperty(LAYER.countryVisited, 'visibility', visibility(countryFillVisible(base, settings)));
  map.setPaintProperty(LAYER.countryVisited, 'fill-color', settings.countryFillColor);
}

export function applyReliefVisibility(map: MapLibreMap, base: BaseStyle, settings: FilmSettings): void {
  if (map.getLayer(LAYER.relief)) map.setLayoutProperty(LAYER.relief, 'visibility', visibility(reliefVisible(base, settings)));
}
