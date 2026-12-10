// Loaded on demand: the classic style starts from the bundled atlas alone and only reaches for these tiles once the
// camera is close enough for the atlas to look coarse.
import type { ExpressionSpecification, LayerSpecification, MapLibreMap } from 'maplibre-gl';
import type { LabelLanguage } from '../core/types';
import { localizedLayer } from './labelLanguage';
import { LAYER, visitedFillOpacity } from './layers';
import { CLASSIC, CLASSIC_DETAIL_MIN_ZOOM as DETAIL_MIN_ZOOM, CLASSIC_DETAIL_SOURCE as DETAIL_SOURCE, CLASSIC_LAYER, FONT_BOLD, FONT_REGULAR, OPENFREEMAP_TILES, OPEN_MAP_TILES_NAME } from './styles';

const FADE_START_ZOOM = 5;
const FADE_END_ZOOM = 6;
/** The visited-country fill follows the atlas's coarse coast, so it bows out as the detailed coast takes over. */
const VISITED_FADE_START_ZOOM = 5.5;
const VISITED_FADE_END_ZOOM = 7.5;

const LAND_LAYER = 'detail-land';
const ROAD = '#ffffff';
/** Translucent so roads read on the bare land and on a visited country's fill alike. */
const ROAD_CASING = 'rgba(112, 96, 70, 0.3)';
const RAIL = '#c9bfad';
const PLACE_LABEL = '#5f574b';

function fadeIn(opacity = 1): ExpressionSpecification {
  return ['interpolate', ['linear'], ['zoom'], FADE_START_ZOOM, 0, FADE_END_ZOOM, opacity];
}

function fadeOut(): ExpressionSpecification {
  return ['interpolate', ['linear'], ['zoom'], FADE_START_ZOOM, 1, FADE_END_ZOOM, 0];
}

const notTunnel: ExpressionSpecification = ['!=', ['get', 'brunnel'], 'tunnel'];
const onLand: ExpressionSpecification = ['!=', ['get', 'maritime'], 1];
const roundLine = { 'line-join': 'round', 'line-cap': 'round' } as const;
const placePaint = { 'text-color': PLACE_LABEL, 'text-halo-color': CLASSIC.land, 'text-halo-width': 1.4, 'text-halo-blur': 0.3 };

function roadLayers(id: string, classes: string[], minzoom: number, width: [zoom: number, pixels: number][]): { before: string; layer: LayerSpecification }[] {
  const filter: ExpressionSpecification = ['all', ['in', ['get', 'class'], ['literal', classes]], notTunnel];
  const widthAt = (extra: number): ExpressionSpecification => ['interpolate', ['exponential', 1.4], ['zoom'], ...width.flatMap(([zoom, pixels]) => [zoom, pixels + extra])] as ExpressionSpecification;
  const appear = (opacity: number): ExpressionSpecification => ['interpolate', ['linear'], ['zoom'], minzoom, 0, minzoom + 1, opacity];
  const shared = { type: 'line', source: DETAIL_SOURCE, 'source-layer': 'transportation', minzoom, filter, layout: roundLine } as const;
  return [
    { before: CLASSIC_LAYER.labels, layer: { ...shared, id: `${id}-casing`, paint: { 'line-color': ROAD_CASING, 'line-width': widthAt(1.2), 'line-opacity': appear(1) } } },
    { before: CLASSIC_LAYER.labels, layer: { ...shared, id, paint: { 'line-color': ROAD, 'line-width': widthAt(0), 'line-opacity': appear(0.9) } } },
  ];
}

/** Each layer with the classic layer it goes directly under. */
const PLACED: readonly { before: string; layer: LayerSpecification }[] = [
  {
    // OpenMapTiles has water but no land shapes, so land is everything the water does not cover. Kept invisible
    // until the tiles are on screen, see revealClassicDetail.
    before: LAYER.countryVisited,
    layer: { id: LAND_LAYER, type: 'background', minzoom: DETAIL_MIN_ZOOM, paint: { 'background-color': CLASSIC.land, 'background-opacity': 0 } },
  },
  {
    before: CLASSIC_LAYER.borders,
    layer: {
      id: 'detail-water',
      type: 'fill',
      source: DETAIL_SOURCE,
      'source-layer': 'water',
      minzoom: DETAIL_MIN_ZOOM,
      filter: ['!=', ['get', 'intermittent'], 1],
      // Solid before the land above starts to show: land fading in under half-transparent water would wash the
      // sea out for the length of the fade. On its way in it also takes over from the atlas's soft shallows.
      paint: { 'fill-color': CLASSIC.ocean, 'fill-opacity': ['interpolate', ['linear'], ['zoom'], DETAIL_MIN_ZOOM, 0, FADE_START_ZOOM, 1] },
    },
  },
  {
    before: CLASSIC_LAYER.borders,
    layer: {
      id: 'detail-waterway',
      type: 'line',
      source: DETAIL_SOURCE,
      'source-layer': 'waterway',
      minzoom: 8,
      filter: ['all', ['in', ['get', 'class'], ['literal', ['river', 'canal']]], notTunnel],
      layout: roundLine,
      paint: { 'line-color': CLASSIC.ocean, 'line-width': ['interpolate', ['exponential', 1.3], ['zoom'], 8, 0.6, 12, 1.8, 16, 5] },
    },
  },
  {
    before: CLASSIC_LAYER.borders,
    layer: {
      id: 'detail-coast',
      type: 'line',
      source: DETAIL_SOURCE,
      'source-layer': 'water',
      minzoom: DETAIL_MIN_ZOOM,
      layout: roundLine,
      paint: { 'line-color': CLASSIC.coast, 'line-width': ['interpolate', ['linear'], ['zoom'], 5, 0.7, 10, 1.1, 14, 1.4], 'line-opacity': fadeIn(0.9) },
    },
  },
  {
    before: CLASSIC_LAYER.coastline,
    layer: {
      id: 'detail-boundary-state',
      type: 'line',
      source: DETAIL_SOURCE,
      'source-layer': 'boundary',
      minzoom: DETAIL_MIN_ZOOM,
      filter: ['all', ['==', ['get', 'admin_level'], 4], onLand],
      layout: roundLine,
      paint: { 'line-color': CLASSIC.border, 'line-width': 0.9, 'line-dasharray': [3, 2], 'line-opacity': fadeIn(0.85) },
    },
  },
  {
    before: CLASSIC_LAYER.coastline,
    layer: {
      id: 'detail-boundary-country',
      type: 'line',
      source: DETAIL_SOURCE,
      'source-layer': 'boundary',
      minzoom: DETAIL_MIN_ZOOM,
      filter: ['all', ['==', ['get', 'admin_level'], 2], onLand],
      layout: roundLine,
      paint: { 'line-color': CLASSIC.border, 'line-width': ['interpolate', ['linear'], ['zoom'], 5, 1.1, 8, 1.6, 12, 2.4], 'line-opacity': fadeIn() },
    },
  },
  {
    before: CLASSIC_LAYER.labels,
    layer: {
      id: 'detail-rail',
      type: 'line',
      source: DETAIL_SOURCE,
      'source-layer': 'transportation',
      minzoom: 9,
      filter: ['all', ['==', ['get', 'class'], 'rail'], notTunnel],
      paint: { 'line-color': RAIL, 'line-width': ['interpolate', ['linear'], ['zoom'], 9, 0.6, 14, 1.4], 'line-dasharray': [5, 3] },
    },
  },
  ...roadLayers('detail-road-street', ['tertiary', 'minor'], 12.5, [
    [12.5, 0.4],
    [15, 2.2],
    [17, 7],
  ]),
  ...roadLayers('detail-road-main', ['primary', 'secondary'], 9.5, [
    [9.5, 0.4],
    [14, 3.2],
    [17, 10],
  ]),
  ...roadLayers('detail-road-highway', ['motorway', 'trunk'], 7, [
    [7, 0.5],
    [10, 1.5],
    [14, 5],
    [17, 14],
  ]),
  {
    before: LAYER.routeCasing,
    layer: {
      id: 'detail-place-village',
      type: 'symbol',
      source: DETAIL_SOURCE,
      'source-layer': 'place',
      minzoom: 11,
      filter: ['in', ['get', 'class'], ['literal', ['village', 'suburb']]],
      layout: { 'text-field': OPEN_MAP_TILES_NAME, 'text-font': FONT_REGULAR, 'text-size': 11.5, 'text-max-width': 8, 'symbol-sort-key': ['get', 'rank'] },
      paint: placePaint,
    },
  },
  {
    before: LAYER.routeCasing,
    layer: {
      id: 'detail-place-town',
      type: 'symbol',
      source: DETAIL_SOURCE,
      'source-layer': 'place',
      minzoom: 8,
      filter: ['==', ['get', 'class'], 'town'],
      layout: {
        'text-field': OPEN_MAP_TILES_NAME,
        'text-font': FONT_REGULAR,
        'text-size': ['interpolate', ['linear'], ['zoom'], 8, 11, 13, 14],
        'text-max-width': 8,
        'symbol-sort-key': ['get', 'rank'],
      },
      paint: placePaint,
    },
  },
  {
    before: LAYER.routeCasing,
    layer: {
      id: 'detail-place-city',
      type: 'symbol',
      source: DETAIL_SOURCE,
      'source-layer': 'place',
      minzoom: FADE_START_ZOOM,
      // Only the biggest cities while the camera is still far: rank 1-3 at zoom 5, all of them from zoom 9.
      filter: ['all', ['==', ['get', 'class'], 'city'], ['<=', ['coalesce', ['get', 'rank'], 10], ['-', ['*', 2.2, ['zoom']], 8]]],
      layout: {
        'text-field': OPEN_MAP_TILES_NAME,
        'text-font': FONT_BOLD,
        'text-size': ['interpolate', ['linear'], ['zoom'], 5, 11.5, 9, 14.5, 13, 18],
        'text-max-width': 8,
        'symbol-sort-key': ['get', 'rank'],
      },
      paint: { ...placePaint, 'text-opacity': fadeIn() },
    },
  },
];

/** The detail layers as defined here, before any label language is applied. */
export const DETAIL_LAYERS: readonly LayerSpecification[] = PLACED.map((placed) => placed.layer);

/** Adds the detail source and layers to a classic style that is on the map. Tiles load from zoom DETAIL_MIN_ZOOM on. */
export function addClassicDetail(map: MapLibreMap, language: LabelLanguage): void {
  if (!map.getSource(DETAIL_SOURCE)) map.addSource(DETAIL_SOURCE, { type: 'vector', url: OPENFREEMAP_TILES });
  for (const { before, layer } of PLACED) {
    if (!map.getLayer(layer.id)) map.addLayer(localizedLayer(layer, language), map.getLayer(before) ? before : undefined);
  }
}

/**
 * Hands the coastline over from the atlas to the tiles as the camera closes in. Called once the tiles for the view
 * are on screen: before that the land would hide the atlas's sea with no water of its own to show.
 */
export function revealClassicDetail(map: MapLibreMap, visitedOpacity: number): void {
  if (!map.getLayer(LAND_LAYER)) return;
  map.setPaintProperty(LAND_LAYER, 'background-opacity', fadeIn());
  map.setPaintProperty(CLASSIC_LAYER.borders, 'line-opacity', fadeOut());
  map.setPaintProperty(CLASSIC_LAYER.coastline, 'line-opacity', fadeOut());
  map.setPaintProperty(LAYER.countryVisited, 'fill-opacity', [
    'interpolate',
    ['linear'],
    ['zoom'],
    VISITED_FADE_START_ZOOM,
    visitedFillOpacity(visitedOpacity),
    VISITED_FADE_END_ZOOM,
    0,
  ]);
}

/** Back to the atlas alone, for when the tiles cannot be loaded. */
export function removeClassicDetail(map: MapLibreMap, visitedOpacity: number): void {
  for (const { layer } of PLACED) {
    if (map.getLayer(layer.id)) map.removeLayer(layer.id);
  }
  if (map.getSource(DETAIL_SOURCE)) map.removeSource(DETAIL_SOURCE);
  if (!map.getLayer(CLASSIC_LAYER.borders)) return;
  map.setPaintProperty(CLASSIC_LAYER.borders, 'line-opacity', 1);
  map.setPaintProperty(CLASSIC_LAYER.coastline, 'line-opacity', 1);
  map.setPaintProperty(LAYER.countryVisited, 'fill-opacity', visitedFillOpacity(visitedOpacity));
}
