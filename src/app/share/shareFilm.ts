// Link backup around the codec: building the URL, handing it to the share sheet or the clipboard, and turning an opened link into a film.
import type { Film } from '../../core/types';
import { getFilm, saveFilm } from '../../storage/db';
import { routeHref } from '../router';
import { decodeFilmLink, encodeFilmLink, encodeFilmLinkUncompressed } from './filmLink';

/** Shown wherever a link is offered: what the link leaves behind. */
export const LINK_OMITS_MEDIA = '사진·음악 제외';

const IMPORTED_LINKS_KEY = 'mapreel:importedLinks';
const REMEMBERED_LINKS = 20;

/** The page address without its route, so a link opens the same deployment it was made on. */
export function appUrl(): string {
  return `${window.location.origin}${window.location.pathname}`;
}

/** Compact links packed ahead of the tap that sends them, by film version. */
const compactUrls = new WeakMap<Film, string>();
const packing = new WeakSet<Film>();

/** Starts packing the film's compact link. Call it when a tap on a link button begins (pointer down, focus, the menu
 *  opening): the compressor is asynchronous, and by the time the tap lands the short link is ready. */
export function prepareFilmLink(film: Film): void {
  if (packing.has(film)) return;
  packing.add(film);
  encodeFilmLink(film).then(
    (payload) => compactUrls.set(film, appUrl() + routeHref({ name: 'import', payload })),
    () => packing.delete(film),
  );
}

/** The film's link, at once: share sheets and the clipboard only answer inside the user's tap. The compact form when
 *  `prepareFilmLink` got to finish for this version of the film, otherwise the same link uncompressed. */
export function filmLinkUrl(film: Film): string {
  return compactUrls.get(film) ?? appUrl() + routeHref({ name: 'import', payload: encodeFilmLinkUncompressed(film) });
}

export type LinkShare = { kind: 'shared' | 'copied' | 'cancelled' } | { kind: 'manual'; url: string };

function copyBySelection(text: string): boolean {
  const field = document.createElement('textarea');
  field.value = text;
  field.readOnly = true;
  field.style.position = 'fixed';
  field.style.opacity = '0';
  document.body.append(field);
  field.select();
  let copied = false;
  try {
    copied = document.execCommand('copy');
  } catch {
    copied = false;
  }
  field.remove();
  return copied;
}

/** Resolves to whether the text reached the clipboard. In-app webviews often lack the async clipboard, hence the selection fallback. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Falls through to the selection copy.
  }
  return copyBySelection(text);
}

/** Phones get the share sheet (send it to yourself, save it to notes); everything else gets the clipboard.
 *  `manual` hands the URL back when neither worked, for the caller to show it for copying by hand.
 *  Must be called straight from the click handler: the first step runs before anything is awaited. */
export async function shareFilmLink(film: Film): Promise<LinkShare> {
  const url = filmLinkUrl(film);
  if (typeof navigator.share === 'function' && navigator.maxTouchPoints > 0) {
    try {
      await navigator.share({ title: film.name, url });
      return { kind: 'shared' };
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return { kind: 'cancelled' };
    }
  }
  return (await copyText(url)) ? { kind: 'copied' } : { kind: 'manual', url };
}

/** Short stand-in for a payload (FNV-1a), enough to tell the last few opened links apart. */
function fingerprint(payload: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < payload.length; index++) hash = Math.imul(hash ^ payload.charCodeAt(index), 0x01000193);
  return `${(hash >>> 0).toString(36)}.${payload.length}`;
}

function readImportedLinks(): [fingerprint: string, filmId: string][] {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(IMPORTED_LINKS_KEY) ?? '[]');
    if (!Array.isArray(stored)) return [];
    return stored.filter((entry): entry is [string, string] => Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1] === 'string');
  } catch {
    return [];
  }
}

async function createFilmFromLink(payload: string): Promise<string> {
  const linkFingerprint = fingerprint(payload);
  const importedLinks = readImportedLinks();
  const existingId = importedLinks.find((entry) => entry[0] === linkFingerprint)?.[1];
  if (existingId && (await getFilm(existingId))) return existingId;

  const film = await decodeFilmLink(payload);
  await saveFilm(film);
  const remembered = importedLinks.filter((entry) => entry[0] !== linkFingerprint);
  remembered.push([linkFingerprint, film.id]);
  try {
    window.localStorage.setItem(IMPORTED_LINKS_KEY, JSON.stringify(remembered.slice(-REMEMBERED_LINKS)));
  } catch {
    // Without the note, opening the link again makes another copy; the film itself is stored.
  }
  return film.id;
}

const importsInFlight = new Map<string, Promise<string>>();

/** Stores the film a link describes and resolves to its id; rejects with `FilmLinkError` for an unreadable link.
 *  Opening the same link again leads to the film it made before, for as long as that film exists. */
export function importFilmLink(payload: string): Promise<string> {
  let pending = importsInFlight.get(payload);
  if (!pending) {
    pending = createFilmFromLink(payload).finally(() => importsInFlight.delete(payload));
    importsInFlight.set(payload, pending);
  }
  return pending;
}
