import { useMemo, useSyncExternalStore } from 'react';

export type Route =
  | { name: 'library' }
  | { name: 'editor'; filmId: string }
  /** A link backup: `payload` is a whole film packed by `encodeFilmLink`. */
  | { name: 'import'; payload: string };

const EDITOR_PREFIX = '#/f/';
const IMPORT_PREFIX = '#/import/';

export function parseRoute(hash: string): Route {
  if (hash.startsWith(EDITOR_PREFIX)) {
    const filmId = decodeURIComponent(hash.slice(EDITOR_PREFIX.length));
    if (filmId) return { name: 'editor', filmId };
  }
  if (hash.startsWith(IMPORT_PREFIX)) {
    const payload = hash.slice(IMPORT_PREFIX.length);
    if (payload) return { name: 'import', payload };
  }
  return { name: 'library' };
}

export function routeHref(route: Route): string {
  if (route.name === 'editor') return `${EDITOR_PREFIX}${encodeURIComponent(route.filmId)}`;
  // The payload is base64url, which needs no escaping.
  if (route.name === 'import') return `${IMPORT_PREFIX}${route.payload}`;
  return '#/';
}

/** `replace` swaps the current history entry, for a page that must not be returned to (an import link once it made its film). */
export function navigate(route: Route, replace = false): void {
  if (replace) window.location.replace(routeHref(route));
  else window.location.hash = routeHref(route);
}

function subscribeToHash(onChange: () => void): () => void {
  window.addEventListener('hashchange', onChange);
  return () => window.removeEventListener('hashchange', onChange);
}

const currentHash = (): string => window.location.hash;

export function useRoute(): Route {
  const hash = useSyncExternalStore(subscribeToHash, currentHash);
  return useMemo(() => parseRoute(hash), [hash]);
}
