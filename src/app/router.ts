import { useMemo, useSyncExternalStore } from 'react';

export type Route = { name: 'library' } | { name: 'editor'; filmId: string };

const EDITOR_PREFIX = '#/f/';

export function parseRoute(hash: string): Route {
  if (hash.startsWith(EDITOR_PREFIX)) {
    const filmId = decodeURIComponent(hash.slice(EDITOR_PREFIX.length));
    if (filmId) return { name: 'editor', filmId };
  }
  return { name: 'library' };
}

export function routeHref(route: Route): string {
  return route.name === 'editor' ? `${EDITOR_PREFIX}${encodeURIComponent(route.filmId)}` : '#/';
}

export function navigate(route: Route): void {
  window.location.hash = routeHref(route);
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
