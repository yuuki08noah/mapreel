import type { ExpressionSpecification, LayerSpecification, MapLibreMap } from 'maplibre-gl';
import type { LabelLanguage } from '../core/types';
import { localizedLayer } from './labelLanguage';
import { LAYER } from './layers';
import { CLASSIC, CLASSIC_DETAIL_MIN_ZOOM as DETAIL_MIN_ZOOM, CLASSIC_DETAIL_SOURCE as DETAIL_SOURCE, CLASSIC_LAYER, FONT_BOLD, OPENFREEMAP_TILES, OPEN_MAP_TILES_NAME, type AtlasPalette } from './styles';

const FADE_START_ZOOM = 5;
const FADE_END_ZOOM = 6;

const LAND_LAYER = 'detail-land';

function fadeIn(opacity = 1): ExpressionSpecification {
  return ['interpolate', ['linear'], ['zoom'], FADE_START_ZOOM, 0, FADE_END_ZOOM, opacity];
}

function fadeOut(): ExpressionSpecification {
  return ['interpolate', ['linear'], ['zoom'], FADE_START_ZOOM, 1, FADE_END_ZOOM, 0];
}

const onLand: ExpressionSpecification = ['!=', ['get', 'maritime'], 1];
const roundLine = { 'line-join': 'round', 'line-cap': 'round' } as const;

function detailLayers(colors: AtlasPalette): readonly { before: string; layer: LayerSpecification }[] {
  return [
    {
      // Water tiles have no land shapes, so the land background waits until the water has loaded.
      before: LAYER.countryVisited,
      layer: { id: LAND_LAYER, type: 'background', minzoom: DETAIL_MIN_ZOOM, paint: { 'background-color': colors.land, 'background-opacity': 0 } },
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
        // Water must be solid before the land background starts covering the atlas.
        paint: { 'fill-color': colors.ocean, 'fill-opacity': ['interpolate', ['linear'], ['zoom'], DETAIL_MIN_ZOOM, 0, FADE_START_ZOOM, 1] },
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
        paint: { 'line-color': colors.border, 'line-width': ['interpolate', ['linear'], ['zoom'], 5, 0.8, 8, 1, 12, 1.2], 'line-opacity': fadeIn() },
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
        filter: ['all', ['==', ['get', 'class'], 'city'], ['<=', ['coalesce', ['get', 'rank'], 10], 3]],
        layout: {
          'text-field': OPEN_MAP_TILES_NAME,
          'text-font': FONT_BOLD,
          'text-size': ['interpolate', ['linear'], ['zoom'], 5, 11.5, 9, 14.5, 13, 18],
          'text-max-width': 8,
          'text-padding': 16,
          'symbol-sort-key': ['get', 'rank'],
        },
        paint: { 'text-color': colors.cityLabel, 'text-halo-color': colors.land, 'text-halo-width': 1.4, 'text-halo-blur': 0.3, 'text-opacity': fadeIn() },
      },
    },
  ];
}

/** The detail layers as defined here, before any label language is applied. */
export const DETAIL_LAYERS: readonly LayerSpecification[] = detailLayers(CLASSIC).map((placed) => placed.layer);

export function addClassicDetail(map: MapLibreMap, language: LabelLanguage, colors: AtlasPalette): void {
  if (!map.getSource(DETAIL_SOURCE)) map.addSource(DETAIL_SOURCE, { type: 'vector', url: OPENFREEMAP_TILES });
  for (const { before, layer } of detailLayers(colors)) {
    if (!map.getLayer(layer.id)) map.addLayer(localizedLayer(layer, language), map.getLayer(before) ? before : undefined);
  }
}

/**
 * Hands the coastline over from the atlas to the tiles as the camera closes in. Called once the tiles for the view
 * are on screen: before that the land would hide the atlas's sea with no water of its own to show.
 */
export function revealClassicDetail(map: MapLibreMap): void {
  if (!map.getLayer(LAND_LAYER)) return;
  map.setPaintProperty(LAND_LAYER, 'background-opacity', fadeIn());
  map.setPaintProperty(CLASSIC_LAYER.borders, 'line-opacity', fadeOut());
  map.setPaintProperty(CLASSIC_LAYER.coastline, 'line-opacity', fadeOut());
}

/** Back to the atlas alone, for when the tiles cannot be loaded. */
export function removeClassicDetail(map: MapLibreMap): void {
  for (const layer of DETAIL_LAYERS) {
    if (map.getLayer(layer.id)) map.removeLayer(layer.id);
  }
  if (map.getSource(DETAIL_SOURCE)) map.removeSource(DETAIL_SOURCE);
  if (!map.getLayer(CLASSIC_LAYER.borders)) return;
  map.setPaintProperty(CLASSIC_LAYER.borders, 'line-opacity', 1);
  map.setPaintProperty(CLASSIC_LAYER.coastline, 'line-opacity', 1);
}
