// A film's route packed into a URL fragment: the backup that survives the browser's storage being wiped.
// Carries stops, legs (hand-drawn paths and via points included) and settings. Photos, the logo and music stay behind.
import { DEFAULT_SETTINGS, DEFAULT_VEHICLE, guessMode, uid, untitledFilmName } from '../../core/defaults';
import { clamp } from '../../core/geo';
import type { Film, FilmSettings, Leg, LngLat, Stop, TravelMode, Vehicle } from '../../core/types';
import { simplifyPath } from '../../services/geometry';
import { LocalizedError } from '../../i18n';
import { distanceKm } from '../geo';
import { filmLinkErrors } from './messages';

/** A link that cannot be turned into a film; its message is ready to show to the user. */
export class FilmLinkError extends LocalizedError {}

const { damaged: DAMAGED, tooNew: TOO_NEW, unsupported: UNSUPPORTED } = filmLinkErrors;

const FORMAT_VERSION = 1;
/** First payload character: how the JSON behind it is packed. */
const DEFLATED = '1';
const PLAIN = '0';
/** Coordinates travel as integers of 1e-5 degrees, about one metre. */
const COORDINATE_SCALE = 1e5;
const MAX_DRAWN_POINTS = 200;
const MAX_VIA_POINTS = 200;
const MAX_STOPS = 500;
const MAX_TEXT_LENGTH = 300;
const MAX_SECONDS = 600;
const MAX_ZOOM = 22;
/** Stops a crafted link from inflating into something that exhausts memory. */
const MAX_UNPACKED_BYTES = 4_000_000;

type LinkSettings = Omit<FilmSettings, 'audioId' | 'logoId'>;

interface LinkStop {
  n: string;
  /** Longitude and latitude, scaled. */
  p: [number, number];
  /** Country code, country name, caption, pause seconds, zoom: only when set. */
  c?: string;
  k?: string;
  t?: string;
  w?: number;
  z?: number;
}

interface LinkLeg {
  m: TravelMode;
  /** Vehicle when it is not the mode's default, then duration, zoom and camera when not automatic. */
  v?: Vehicle;
  d?: number;
  z?: number;
  c?: 'follow' | 'overview';
  /** Hand-drawn path between the two stops: scaled longitude/latitude steps, each from the point before it. */
  g?: number[];
  /** Via points the route passes through, as steps like `g`. */
  r?: number[];
}

interface LinkFilm {
  v: number;
  n: string;
  /** Present when the name still follows the route. */
  a?: 1;
  s: LinkStop[];
  l: LinkLeg[];
  /** Settings that differ from the defaults. */
  o?: Partial<LinkSettings>;
}

type SettingRule = 'text' | 'color' | 'flag' | { min: number; max: number } | { oneOf: readonly unknown[] };

const CORNERS = { oneOf: ['top-left', 'top-right', 'bottom-left', 'bottom-right'] } as const;

/** What a link may set, and to what: anything else in a link is ignored and the default kept. */
const SETTING_RULES: Record<keyof LinkSettings, SettingRule> = {
  title: 'text',
  subtitle: 'text',
  style: { oneOf: ['classic', 'light', 'dark', 'liberty', 'satellite', 'outdoor'] },
  projection: { oneOf: ['globe', 'mercator'] },
  terrain3d: 'flag',
  tiltShift: 'flag',
  aspect: { oneOf: ['16:9', '9:16', '1:1'] },
  resolution: { oneOf: [720, 1080, 1440, 2160] },
  fps: { oneOf: [30, 60] },
  pace: { min: 0.5, max: 2 },
  lineColor: 'color',
  lineWidth: { min: 1, max: 12 },
  lineStyle: { oneOf: ['solid', 'dashed'] },
  pointColor: 'color',
  countryFill: 'flag',
  countryFillColor: 'color',
  showLabels: 'flag',
  showStats: 'flag',
  units: { oneOf: ['km', 'mi'] },
  intro: 'flag',
  outro: 'flag',
  font: { oneOf: ['Inter', 'Space Grotesk', 'Fraunces', 'JetBrains Mono', 'Noto Sans KR'] },
  audioVolume: { min: 0, max: 1 },
  labelLanguage: { oneOf: ['auto', 'local', 'ko', 'en'] },
  logoCorner: CORNERS,
  logoSize: { min: 0.02, max: 0.5 },
  cardDesign: { oneOf: ['minimal', 'bold', 'postcard'] },
  statsCorner: CORNERS,
};

const SETTING_KEYS = Object.keys(SETTING_RULES) as (keyof LinkSettings)[];
const TRAVEL_MODES: readonly unknown[] = ['flight', 'drive', 'bus', 'bike', 'walk', 'train', 'sea', 'line'] satisfies TravelMode[];
const VEHICLES: readonly unknown[] = ['none', 'plane', 'car', 'bus', 'train', 'bike', 'walker', 'boat', 'balloon', 'helicopter'] satisfies Vehicle[];
const HEX_COLOR = /^#[0-9a-f]{6}$/i;
const COUNTRY_CODE = /^[A-Z]{2}$/;

const scaled = (degrees: number): number => Math.round(degrees * COORDINATE_SCALE);
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** Points as scaled longitude/latitude steps, each from the point before it, the first from `start`. */
function packSteps(points: readonly LngLat[], start: [number, number]): number[] {
  const steps: number[] = [];
  let [longitude, latitude] = start;
  for (const point of points) {
    const nextLongitude = scaled(point[0]);
    const nextLatitude = scaled(point[1]);
    steps.push(nextLongitude - longitude, nextLatitude - latitude);
    longitude = nextLongitude;
    latitude = nextLatitude;
  }
  return steps;
}

function packFilm(film: Film): LinkFilm {
  const stops = film.stops.map((stop) => {
    const packed: LinkStop = { n: stop.name, p: [scaled(stop.lngLat[0]), scaled(stop.lngLat[1])] };
    if (stop.countryCode) packed.c = stop.countryCode;
    if (stop.countryName) packed.k = stop.countryName;
    if (stop.caption) packed.t = stop.caption;
    if (stop.pause !== null) packed.w = stop.pause;
    if (stop.zoom !== null) packed.z = stop.zoom;
    return packed;
  });
  // A film whose legs do not line up with its stops is linked without them; the editor rebuilds them on open.
  const legs = film.legs.length !== Math.max(0, stops.length - 1) ? [] : film.legs.map((leg, index) => {
    const packed: LinkLeg = { m: leg.mode };
    if (leg.vehicle !== DEFAULT_VEHICLE[leg.mode]) packed.v = leg.vehicle;
    if (leg.duration !== null) packed.d = leg.duration;
    if (leg.zoom !== null) packed.z = leg.zoom;
    if (leg.camera !== 'auto') packed.c = leg.camera;
    // A drawn path's stops are its ends and are not repeated.
    if (leg.drawn) packed.g = packSteps(simplifyPath(leg.geometry, MAX_DRAWN_POINTS).slice(1, -1), stops[index].p);
    else if (leg.via) packed.r = packSteps(leg.via, stops[index].p);
    return packed;
  });
  const packed: LinkFilm = { v: FORMAT_VERSION, n: film.name, s: stops, l: legs };
  if (film.autoName) packed.a = 1;
  let settings: Record<string, unknown> | null = null;
  for (const key of SETTING_KEYS) {
    if (film.settings[key] !== DEFAULT_SETTINGS[key]) (settings ??= {})[key] = film.settings[key];
  }
  if (settings) packed.o = settings;
  return packed;
}

function unpackStop(value: unknown): Stop {
  if (!isRecord(value) || typeof value.n !== 'string' || !Array.isArray(value.p)) throw new FilmLinkError(DAMAGED);
  const [longitude, latitude] = value.p as unknown[];
  if (!isFiniteNumber(longitude) || !isFiniteNumber(latitude) || Math.abs(latitude) > 90 * COORDINATE_SCALE || Math.abs(longitude) > 540 * COORDINATE_SCALE) {
    throw new FilmLinkError(DAMAGED);
  }
  const stop: Stop = {
    id: uid(),
    name: value.n.slice(0, MAX_TEXT_LENGTH),
    lngLat: [longitude / COORDINATE_SCALE, latitude / COORDINATE_SCALE],
    photoIds: [],
    pause: isFiniteNumber(value.w) ? clamp(value.w, 0, MAX_SECONDS) : null,
    zoom: isFiniteNumber(value.z) ? clamp(value.z, 0, MAX_ZOOM) : null,
  };
  if (typeof value.c === 'string' && COUNTRY_CODE.test(value.c)) stop.countryCode = value.c;
  if (typeof value.k === 'string' && value.k) stop.countryName = value.k.slice(0, MAX_TEXT_LENGTH);
  if (typeof value.t === 'string' && value.t) stop.caption = value.t.slice(0, MAX_TEXT_LENGTH);
  return stop;
}

/** Points a link carries as steps from `start`, or null when it carries none (or ones that cannot be read). */
function unpackSteps(steps: unknown, start: LngLat, maximumPoints: number): LngLat[] | null {
  if (!Array.isArray(steps) || steps.length % 2 !== 0 || steps.length > maximumPoints * 2 || !steps.every(isFiniteNumber)) return null;
  const points: LngLat[] = [];
  let longitude = scaled(start[0]);
  let latitude = scaled(start[1]);
  for (let index = 0; index < steps.length; index += 2) {
    longitude += steps[index];
    latitude += steps[index + 1];
    points.push([longitude / COORDINATE_SCALE, latitude / COORDINATE_SCALE]);
  }
  return points;
}

function unpackLeg(value: unknown, from: Stop, to: Stop): Leg {
  const packed = isRecord(value) ? value : {};
  const mode = TRAVEL_MODES.includes(packed.m) ? (packed.m as TravelMode) : guessMode(distanceKm(from.lngLat, to.lngLat));
  const leg: Leg = {
    id: uid(),
    from: from.id,
    to: to.id,
    mode,
    vehicle: VEHICLES.includes(packed.v) ? (packed.v as Vehicle) : DEFAULT_VEHICLE[mode],
    geometry: [],
    // Routes are not carried: the editor requests them again when the film is opened.
    status: 'pending',
    duration: isFiniteNumber(packed.d) && packed.d > 0 ? Math.min(packed.d, MAX_SECONDS) : null,
    zoom: isFiniteNumber(packed.z) ? clamp(packed.z, 0, MAX_ZOOM) : null,
    camera: packed.c === 'follow' || packed.c === 'overview' ? packed.c : 'auto',
  };
  // Without a drawn path the leg is routed, through the via points the link carries.
  const drawnPath = unpackSteps(packed.g, from.lngLat, MAX_DRAWN_POINTS);
  if (drawnPath) {
    leg.geometry = [from.lngLat, ...drawnPath, to.lngLat];
    leg.status = 'ok';
    leg.drawn = true;
    return leg;
  }
  const via = unpackSteps(packed.r, from.lngLat, MAX_VIA_POINTS);
  if (via && via.length > 0) leg.via = via;
  return leg;
}

function allowedSetting(rule: SettingRule, value: unknown): unknown {
  if (rule === 'flag') return typeof value === 'boolean' ? value : undefined;
  if (rule === 'text') return typeof value === 'string' ? value.slice(0, MAX_TEXT_LENGTH) : undefined;
  if (rule === 'color') return typeof value === 'string' && HEX_COLOR.test(value) ? value : undefined;
  if ('oneOf' in rule) return rule.oneOf.includes(value) ? value : undefined;
  return isFiniteNumber(value) ? clamp(value, rule.min, rule.max) : undefined;
}

function unpackSettings(value: unknown): FilmSettings {
  const settings: Record<string, unknown> = { ...DEFAULT_SETTINGS };
  if (isRecord(value)) {
    for (const key of SETTING_KEYS) {
      const allowed = key in value ? allowedSetting(SETTING_RULES[key], value[key]) : undefined;
      if (allowed !== undefined) settings[key] = allowed;
    }
  }
  return settings as unknown as FilmSettings;
}

/** Builds a new film (fresh ids, no photos) from what a link carried. */
function unpackFilm(value: unknown): Film {
  if (!isRecord(value) || !Array.isArray(value.s) || value.s.length > MAX_STOPS) throw new FilmLinkError(DAMAGED);
  if (!isFiniteNumber(value.v) || value.v > FORMAT_VERSION) throw new FilmLinkError(TOO_NEW);
  const stops = value.s.map(unpackStop);
  const packedLegs: unknown[] = Array.isArray(value.l) ? value.l : [];
  const legs: Leg[] = [];
  for (let index = 0; index < stops.length - 1; index++) legs.push(unpackLeg(packedLegs[index], stops[index], stops[index + 1]));
  const name = typeof value.n === 'string' ? value.n.trim().slice(0, MAX_TEXT_LENGTH) : '';
  const now = Date.now();
  return {
    id: uid(),
    name: name || untitledFilmName(),
    autoName: value.a === 1 || name === '',
    createdAt: now,
    updatedAt: now,
    stops,
    legs,
    settings: unpackSettings(value.o),
    pinned: false,
    archived: false,
  };
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  // Chunked: spreading a large array into one call overflows the argument limit.
  for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(text: string): Uint8Array {
  const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

async function pipeBytes(bytes: Uint8Array<ArrayBuffer>, through: CompressionStream | DecompressionStream, maximumBytes: number): Promise<Uint8Array> {
  const reader = new Blob([bytes]).stream().pipeThrough(through).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maximumBytes) {
      await reader.cancel();
      throw new RangeError('unpacked link is too large');
    }
    chunks.push(value);
  }
  const joined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return joined;
}

/** The film as a URL-safe payload without compression: about three times longer, but ready at once. Share sheets and
 *  the clipboard only answer inside the user's tap, which waiting for the compressor would let pass. */
export function encodeFilmLinkUncompressed(film: Film): string {
  return PLAIN + toBase64Url(new TextEncoder().encode(JSON.stringify(packFilm(film))));
}

/** The film as a URL-safe payload: JSON, deflated where the browser can, base64url. */
export async function encodeFilmLink(film: Film): Promise<string> {
  if (typeof CompressionStream === 'undefined') return encodeFilmLinkUncompressed(film);
  const json = new TextEncoder().encode(JSON.stringify(packFilm(film)));
  return DEFLATED + toBase64Url(await pipeBytes(json, new CompressionStream('deflate-raw'), Infinity));
}

/** Reads a payload back into a new film; rejects with `FilmLinkError` when it cannot. Legs come back unrouted unless hand-drawn. */
export async function decodeFilmLink(payload: string): Promise<Film> {
  const packing = payload[0];
  if (packing !== DEFLATED && packing !== PLAIN) throw new FilmLinkError(DAMAGED);
  if (packing === DEFLATED && typeof DecompressionStream === 'undefined') throw new FilmLinkError(UNSUPPORTED);
  let value: unknown;
  try {
    // Messengers sometimes glue punctuation to the end of a link.
    const packed = fromBase64Url(payload.slice(1).replace(/[^\w-]/g, '')) as Uint8Array<ArrayBuffer>;
    const json = packing === DEFLATED ? await pipeBytes(packed, new DecompressionStream('deflate-raw'), MAX_UNPACKED_BYTES) : packed;
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(json));
  } catch {
    throw new FilmLinkError(DAMAGED);
  }
  return unpackFilm(value);
}
