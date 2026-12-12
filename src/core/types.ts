// Shared data model. Every module codes against these types; change them only through the integrator.

export type LngLat = [lng: number, lat: number];

/** How a leg travels; decides the routing service and the default vehicle. */
export type TravelMode = 'flight' | 'drive' | 'bus' | 'bike' | 'walk' | 'train' | 'sea' | 'line';

/** What moves along a leg. `none` draws only the line. */
export type Vehicle =
  | 'none' | 'plane' | 'car' | 'bus' | 'train' | 'bike' | 'walker' | 'boat' | 'balloon' | 'helicopter';

export interface Stop {
  id: string;
  name: string;
  lngLat: LngLat;
  /** Set when the place is an airport or a passenger port; drives the automatic travel mode. */
  hub?: 'airport' | 'port';
  /** ISO 3166-1 alpha-2, upper case, when known (used for flags and country fill). */
  countryCode?: string;
  countryName?: string;
  /** Ids of PhotoRecord entries shown at this stop. */
  photoIds: string[];
  /** Seconds to hold at this stop; null = auto. */
  pause: number | null;
  /** Map zoom while holding at this stop; null = auto. */
  zoom: number | null;
  /** Optional caption shown while at the stop. */
  caption?: string;
}

export type LegStatus = 'pending' | 'ok' | 'error';

/** legs[i] connects stops[i] -> stops[i + 1]; legs.length === max(0, stops.length - 1). */
export interface Leg {
  id: string;
  /** Stop ids this leg connects; lets the editor keep routed legs when stops are reordered. */
  from: string;
  to: string;
  mode: TravelMode;
  vehicle: Vehicle;
  /** Full path including both endpoints. Empty until routed. */
  geometry: LngLat[];
  status: LegStatus;
  /** Seconds for the move; null = auto. */
  duration: number | null;
  /** Peak zoom during the move; null = auto. */
  zoom: number | null;
  camera: 'auto' | 'follow' | 'overview';
  /** Geometry was drawn by hand; routing must never replace it. */
  drawn?: boolean;
  /** Mode was picked automatically (not by the user), so it may be swapped when that mode cannot route. */
  modeAuto?: boolean;
  /** User-placed via points the route must pass through, in travel order (not including the two stops). */
  via?: LngLat[];
  /** Geometry is a straight-line stand-in because routing found no path; the editor offers a retry. */
  fallback?: boolean;
  /** ROUTE_VERSION of the routing that made the geometry; absent on legs routed by older builds and on tracks imported from a file. */
  routeVersion?: number;
}

export type MapStyleId = 'classic' | 'light' | 'dark' | 'liberty' | 'satellite' | 'outdoor';
export type Aspect = '16:9' | '9:16' | '1:1';
export type Resolution = 720 | 1080 | 1440 | 2160;
/** 'auto' follows the app's UI language (live, and at export time). */
export type LabelLanguage = 'auto' | 'local' | 'ko' | 'en';
export type Corner = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
export type CardDesign = 'minimal' | 'bold' | 'postcard';
export type FontId = 'Inter' | 'Space Grotesk' | 'Fraunces' | 'JetBrains Mono' | 'Noto Sans KR';

export interface FilmSettings {
  title: string;
  subtitle: string;
  style: MapStyleId;
  projection: 'globe' | 'mercator';
  terrain3d: boolean;
  /** Miniature look: blur top and bottom bands + saturation boost, applied in the compositor. */
  tiltShift: boolean;
  aspect: Aspect;
  resolution: Resolution;
  fps: 30 | 60;
  /** Global speed multiplier, 0.5 (slow) .. 2 (fast). */
  pace: number;
  lineColor: string;
  lineWidth: number;
  lineStyle: 'solid' | 'dashed';
  pointColor: string;
  /** Fill visited countries (classic/light/dark styles). */
  countryFill: boolean;
  countryFillColor: string;
  showLabels: boolean;
  showStats: boolean;
  units: 'km' | 'mi';
  intro: boolean;
  outro: boolean;
  font: FontId;
  /** AudioRecord id muxed into the export, or null. */
  audioId: string | null;
  /** 0..1 */
  audioVolume: number;
  /** Basemap and country label language. */
  labelLanguage: LabelLanguage;
  /** PhotoRecord id of a user logo drawn as a watermark, or null. */
  logoId: string | null;
  logoCorner: Corner;
  /** Logo width as a fraction of the frame's short side. */
  logoSize: number;
  /** Look of the intro title and outro recap cards. */
  cardDesign: CardDesign;
  statsCorner: Corner;
}

export interface Film {
  id: string;
  /** Shape version of saved settings; older films are upgraded once in normalizeFilm. */
  settingsVersion?: number;
  name: string;
  /** The name follows the route ("서울 → 부산") until the user renames the film. */
  autoName?: boolean;
  createdAt: number;
  updatedAt: number;
  stops: Stop[];
  legs: Leg[];
  settings: FilmSettings;
  pinned: boolean;
  archived: boolean;
}

export interface PhotoRecord {
  id: string;
  blob: Blob;
  /** ~512px JPEG/WebP thumbnail used on the map and in lists. */
  thumb: Blob;
  width: number;
  height: number;
  lngLat?: LngLat;
  takenAt?: number;
  name: string;
}

export interface AudioRecord {
  id: string;
  blob: Blob;
  name: string;
  duration: number;
}

/** Resolves a photo id to a decoded thumbnail for rendering (map markers, overlay). */
export type PhotoResolver = (id: string) => Promise<ImageBitmap | null>;

export interface Viewport {
  /** CSS pixels of the map container. */
  width: number;
  height: number;
}
