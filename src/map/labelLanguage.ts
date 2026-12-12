import type { ExpressionSpecification, LayerSpecification, MapLibreMap } from 'maplibre-gl';
import type { LabelLanguage } from '../core/types';
import { getLanguage } from '../i18n';

type TextField = string | ExpressionSpecification | undefined;

/**
 * Name properties tried first for each language, in the OpenMapTiles schema the remote tiles use (verified against
 * the OpenFreeMap TileJSON: `name`, `name:ko`, `name:en`, `name:latin`, ...). The classic country labels carry the
 * same properties, so one rule serves every basemap.
 */
const PREFERRED_NAMES: Record<Exclude<LabelLanguage, 'auto'>, readonly string[]> = {
  ko: ['name:ko'],
  en: ['name:en', 'name:latin'],
  local: ['name'],
};

const NAME_PROPERTY = /^name(?:$|[:_])/;
const NAME_TOKEN = /\{name(?:[:_][^}]*)?\}/;
const TOKEN = /\{([^}]+)\}/g;

/** True for a label that shows a place name (and not a road number, a house number or an icon alone). */
export function readsPlaceName(textField: unknown): boolean {
  if (typeof textField === 'string') return NAME_TOKEN.test(textField);
  if (!Array.isArray(textField)) return false;
  if (textField[0] === 'get' && typeof textField[1] === 'string' && NAME_PROPERTY.test(textField[1])) return true;
  for (let index = 1; index < textField.length; index++) {
    if (Array.isArray(textField[index]) && readsPlaceName(textField[index])) return true;
  }
  return false;
}

/** `"{name} ({ref})"` as an expression, since a token string is plain text once it sits inside one. */
function tokensToExpression(text: string): ExpressionSpecification {
  const pieces: (string | ExpressionSpecification)[] = [];
  let consumed = 0;
  for (const match of text.matchAll(TOKEN)) {
    if (match.index > consumed) pieces.push(text.slice(consumed, match.index));
    pieces.push(['coalesce', ['get', match[1]], '']);
    consumed = match.index + match[0].length;
  }
  if (consumed < text.length) pieces.push(text.slice(consumed));
  return ['concat', ...pieces] as ExpressionSpecification;
}

/**
 * The label text in the requested language: its name when the feature has one, otherwise whatever the basemap
 * showed. Labels that are not place names come back untouched.
 */
export function localizedTextField(original: TextField, language: LabelLanguage): TextField {
  if (original === undefined || !readsPlaceName(original)) return original;
  const fallback = typeof original === 'string' ? tokensToExpression(original) : original;
  const preferred = PREFERRED_NAMES[language === 'auto' ? getLanguage() : language].map((property): ExpressionSpecification => ['get', property]);
  return ['coalesce', ...preferred, fallback] as ExpressionSpecification;
}

/** The layer with its label in the requested language; the same object when it has no place name to translate. */
export function localizedLayer(layer: LayerSpecification, language: LabelLanguage): LayerSpecification {
  if (layer.type !== 'symbol') return layer;
  const original = layer.layout?.['text-field'] as TextField;
  const localized = localizedTextField(original, language);
  return localized === original ? layer : { ...layer, layout: { ...layer.layout, 'text-field': localized } };
}

/**
 * Switches the labels of layers already on the map. `originals` are the layers as the basemap defined them, so
 * switching back and forth never stacks one language's rule on another's.
 */
export function applyLabelLanguage(map: MapLibreMap, originals: readonly LayerSpecification[], language: LabelLanguage): void {
  for (const layer of originals) {
    if (layer.type !== 'symbol') continue;
    const original = layer.layout?.['text-field'] as TextField;
    const localized = localizedTextField(original, language);
    if (localized !== original && map.getLayer(layer.id)) map.setLayoutProperty(layer.id, 'text-field', localized, { validate: false });
  }
}
