// The film the user last worked on, kept where the landing page (plain HTML, no IndexedDB access) can read it too.
import type { Film } from '../../core/types';

/** Also read by the inline script in the landing page's index.html. */
const LAST_FILM_KEY = 'mapreel:lastFilm';

export interface LastFilm {
  id: string;
  name: string;
}

let lastWritten: string | null = null;

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function readLastFilm(): LastFilm | null {
  try {
    const text = storage()?.getItem(LAST_FILM_KEY);
    if (!text) return null;
    const value: unknown = JSON.parse(text);
    if (typeof value !== 'object' || value === null) return null;
    const { id, name } = value as Record<string, unknown>;
    return typeof id === 'string' && typeof name === 'string' ? { id, name } : null;
  } catch {
    return null;
  }
}

export function rememberLastFilm(film: Pick<Film, 'id' | 'name'>): void {
  const text = JSON.stringify({ id: film.id, name: film.name });
  if (text === lastWritten) return;
  try {
    storage()?.setItem(LAST_FILM_KEY, text);
    lastWritten = text;
  } catch {
    // Storage is blocked or full: resuming then falls back to the most recently edited film.
  }
}

/** Forgets the film when it is the remembered one (it was deleted or can no longer be opened). */
export function forgetLastFilm(filmId: string): void {
  if (readLastFilm()?.id !== filmId) return;
  lastWritten = null;
  try {
    storage()?.removeItem(LAST_FILM_KEY);
  } catch {
    // Nothing was stored to begin with.
  }
}
