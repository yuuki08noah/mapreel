import { describe, expect, it } from 'vitest';
import { newFilm, normalizeFilm } from './defaults';
import type { Film } from './types';

function savedFilm(labelLanguage: Film['settings']['labelLanguage'], settingsVersion?: number): Film {
  const film = newFilm('Trip');
  return { ...film, settingsVersion, settings: { ...film.settings, labelLanguage } };
}

describe('normalizeFilm map label language', () => {
  it('makes films saved before map names followed the app follow it now', () => {
    expect(normalizeFilm(savedFilm('ko', undefined)).settings.labelLanguage).toBe('auto');
    expect(normalizeFilm(savedFilm('en', undefined)).settings.labelLanguage).toBe('auto');
  });

  it('keeps a language the user chose after the upgrade', () => {
    expect(normalizeFilm(savedFilm('ko', 2)).settings.labelLanguage).toBe('ko');
    expect(normalizeFilm(normalizeFilm(savedFilm('en', 2))).settings.labelLanguage).toBe('en');
  });

  it('keeps local names on old films', () => {
    expect(normalizeFilm(savedFilm('local', undefined)).settings.labelLanguage).toBe('local');
  });

  it('starts new films following the app language', () => {
    expect(newFilm().settings.labelLanguage).toBe('auto');
  });
});
