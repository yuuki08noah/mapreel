import { getLanguage, messagesFor, type Language } from '../i18n';
import { FILM_MESSAGES } from './messages';
import type { FilmSettings, TravelMode, Vehicle, Film, Stop } from './types';

export const DEFAULT_SETTINGS: FilmSettings = {
  title: '',
  subtitle: '',
  style: 'dark',
  projection: 'globe',
  terrain3d: false,
  tiltShift: false,
  aspect: '16:9',
  resolution: 1080,
  fps: 30,
  pace: 1,
  lineColor: '#ff5a36',
  lineWidth: 4,
  lineStyle: 'solid',
  pointColor: '#ffffff',
  countryFill: true,
  countryFillColor: '#ffb347',
  showLabels: true,
  showStats: true,
  units: 'km',
  intro: true,
  outro: true,
  font: 'Inter',
  audioId: null,
  audioVolume: 0.8,
  labelLanguage: 'auto',
  logoId: null,
  logoCorner: 'top-right',
  logoSize: 0.12,
  cardDesign: 'minimal',
  statsCorner: 'bottom-right',
};

export const DEFAULT_VEHICLE: Record<TravelMode, Vehicle> = {
  flight: 'plane',
  drive: 'car',
  bus: 'bus',
  bike: 'bike',
  walk: 'walker',
  train: 'train',
  sea: 'boat',
  line: 'none',
};

/** Straight-line distance past which a new leg flies rather than going overland. */
const FLIGHT_DISTANCE_KM = 1200;

/** Travel mode for a new leg: a flight between two airports and a boat between two ports; otherwise a flight past
 *  1200 km in a straight line and a train below that. */
export function guessMode(distanceKm: number, fromHub?: Stop['hub'], toHub?: Stop['hub']): TravelMode {
  if (fromHub === 'airport' && toHub === 'airport') return 'flight';
  if (fromHub === 'port' && toHub === 'port') return 'sea';
  return distanceKm > FLIGHT_DISTANCE_KM ? 'flight' : 'train';
}

/** Films saved by older builds lack newer settings; fill them so every reader sees the current shape. */
const SETTINGS_VERSION = 2;

export function normalizeFilm(film: Film): Film {
  const settings = { ...DEFAULT_SETTINGS, ...film.settings };
  // Version 1 copied the UI language into the film; map names now follow the app language unless chosen per film.
  if ((film.settingsVersion ?? 1) < 2 && (settings.labelLanguage === 'en' || settings.labelLanguage === 'ko')) settings.labelLanguage = 'auto';
  return { ...film, settings, settingsVersion: SETTINGS_VERSION };
}

export const uid = (): string => crypto.randomUUID();

/** Name of a film that has no stops to be named after yet. */
export function untitledFilmName(language: Language = getLanguage()): string {
  return messagesFor(FILM_MESSAGES, language).untitled;
}

/** Without a name the film is named after its route until the user renames it. Map labels start in the UI language. */
export function newFilm(name?: string): Film {
  const now = Date.now();
  const language = getLanguage();
  return {
    id: uid(),
    name: name ?? untitledFilmName(language),
    autoName: name === undefined,
    createdAt: now,
    updatedAt: now,
    stops: [],
    legs: [],
    settings: { ...DEFAULT_SETTINGS },
    settingsVersion: SETTINGS_VERSION,
    pinned: false,
    archived: false,
  };
}

/** Every film is framed in a fixed CSS-pixel viewport (short side 540) so preview and export frame identically;
 *  the export reaches its output size through pixelRatio = outputShortSide / 540. */
export const CANONICAL_SHORT_SIDE = 540;
export function canonicalViewport(aspect: FilmSettings['aspect']): { width: number; height: number } {
  const long = 960;
  if (aspect === '16:9') return { width: long, height: CANONICAL_SHORT_SIDE };
  if (aspect === '9:16') return { width: CANONICAL_SHORT_SIDE, height: long };
  return { width: CANONICAL_SHORT_SIDE, height: CANONICAL_SHORT_SIDE };
}

export const RESOLUTION_SIZE = (res: FilmSettings['resolution'], aspect: FilmSettings['aspect']): { width: number; height: number } => {
  const short = res;
  const long = Math.round((short * 16) / 9 / 2) * 2;
  if (aspect === '16:9') return { width: long, height: short };
  if (aspect === '9:16') return { width: short, height: long };
  return { width: short, height: short };
};
