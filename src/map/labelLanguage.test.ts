import type { ExpressionSpecification, LayerSpecification } from 'maplibre-gl';
import { describe, expect, it } from 'vitest';
import { localizedLayer, localizedTextField, readsPlaceName } from './labelLanguage';

/** The name expression every OpenFreeMap style uses. */
const OPEN_FREE_MAP_NAME: ExpressionSpecification = [
  'case',
  ['has', 'name:nonlatin'],
  ['concat', ['get', 'name:latin'], '\n', ['get', 'name:nonlatin']],
  ['coalesce', ['get', 'name_en'], ['get', 'name']],
];

describe('readsPlaceName', () => {
  it('recognises name expressions and name tokens', () => {
    expect(readsPlaceName(OPEN_FREE_MAP_NAME)).toBe(true);
    expect(readsPlaceName(['get', 'name'])).toBe(true);
    expect(readsPlaceName('{name:latin} {name:nonlatin}')).toBe(true);
  });

  it('leaves road numbers, house numbers and unrelated properties alone', () => {
    expect(readsPlaceName(['to-string', ['get', 'ref']])).toBe(false);
    expect(readsPlaceName('{housenumber}')).toBe(false);
    expect(readsPlaceName(['get', 'namespace'])).toBe(false);
    expect(readsPlaceName(undefined)).toBe(false);
  });
});

describe('localizedTextField', () => {
  it('prefers the Korean name and falls back to what the basemap showed', () => {
    expect(localizedTextField(OPEN_FREE_MAP_NAME, 'ko')).toEqual(['coalesce', ['get', 'name:ko'], OPEN_FREE_MAP_NAME]);
  });

  it('prefers the English name, then the Latin spelling', () => {
    expect(localizedTextField(OPEN_FREE_MAP_NAME, 'en')).toEqual(['coalesce', ['get', 'name:en'], ['get', 'name:latin'], OPEN_FREE_MAP_NAME]);
  });

  it('shows the name as written locally', () => {
    expect(localizedTextField(OPEN_FREE_MAP_NAME, 'local')).toEqual(['coalesce', ['get', 'name'], OPEN_FREE_MAP_NAME]);
  });

  it('turns a token string into an expression so it still resolves inside the fallback', () => {
    expect(localizedTextField('{name} ({ele} m)', 'ko')).toEqual([
      'coalesce',
      ['get', 'name:ko'],
      ['concat', ['coalesce', ['get', 'name'], ''], ' (', ['coalesce', ['get', 'ele'], ''], ' m)'],
    ]);
  });

  it('returns labels without a place name unchanged', () => {
    const shield: ExpressionSpecification = ['to-string', ['get', 'ref']];
    expect(localizedTextField(shield, 'ko')).toBe(shield);
    expect(localizedTextField(undefined, 'en')).toBeUndefined();
  });
});

describe('localizedLayer', () => {
  const cityLabels: LayerSpecification = {
    id: 'label_city',
    type: 'symbol',
    source: 'openmaptiles',
    'source-layer': 'place',
    layout: { 'text-field': OPEN_FREE_MAP_NAME, 'text-size': 14 },
  };

  it('rewrites only the text of a place label and leaves the original untouched', () => {
    const localized = localizedLayer(cityLabels, 'en');
    expect(localized).not.toBe(cityLabels);
    expect(localized).toMatchObject({ id: 'label_city', layout: { 'text-size': 14, 'text-field': ['coalesce', ['get', 'name:en'], ['get', 'name:latin'], OPEN_FREE_MAP_NAME] } });
    expect(cityLabels.layout?.['text-field']).toBe(OPEN_FREE_MAP_NAME);
  });

  it('keeps layers without a place name as the same object', () => {
    const water: LayerSpecification = { id: 'water', type: 'fill', source: 'openmaptiles', 'source-layer': 'water' };
    const arrows: LayerSpecification = { id: 'road_one_way_arrow', type: 'symbol', source: 'openmaptiles', 'source-layer': 'transportation', layout: { 'icon-image': 'arrow' } };
    expect(localizedLayer(water, 'ko')).toBe(water);
    expect(localizedLayer(arrows, 'ko')).toBe(arrows);
  });
});
