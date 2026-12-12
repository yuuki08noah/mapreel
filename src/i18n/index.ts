import { useSyncExternalStore } from 'react';

export type Language = 'en' | 'ko';

export const LANGUAGES: { value: Language; label: string }[] = [
  { value: 'en', label: 'English' },
  { value: 'ko', label: '한국어' },
];

const STORAGE_KEY = 'mapreel:language';
const listeners = new Set<() => void>();

function readStoredLanguage(): Language {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(STORAGE_KEY) === 'ko' ? 'ko' : 'en';
  } catch {
    return 'en';
  }
}

let currentLanguage: Language = readStoredLanguage();

export function getLanguage(): Language {
  return currentLanguage;
}

export function setLanguage(language: Language): void {
  if (language === currentLanguage) return;
  currentLanguage = language;
  try {
    localStorage.setItem(STORAGE_KEY, language);
  } catch {
    // Private modes can refuse storage; the choice still holds for this page.
  }
  if (typeof document !== 'undefined') document.documentElement.lang = language;
  for (const listener of listeners) listener();
}

export function subscribeLanguage(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useLanguage(): Language {
  return useSyncExternalStore(subscribeLanguage, getLanguage, getLanguage);
}

/** One dictionary per area keeps message files next to the code that uses them. Both languages must have the same keys. */
export function defineMessages<Messages>(messages: { en: Messages; ko: Messages }): { en: Messages; ko: Messages } {
  return messages;
}

/** React components: re-render when the language changes. */
export function useMessages<Messages>(messages: { en: Messages; ko: Messages }): Messages {
  return messages[useLanguage()];
}

/** Non-React code (store, services, canvas overlay): read at call time. */
export function messagesFor<Messages>(messages: { en: Messages; ko: Messages }, language: Language = currentLanguage): Messages {
  return messages[language];
}

export function intlLocale(language: Language = currentLanguage): string {
  return language === 'ko' ? 'ko-KR' : 'en-US';
}

if (typeof document !== 'undefined') document.documentElement.lang = currentLanguage;

/** Thrown by services for problems the user should read; UI shows the message in the current language. */
export class LocalizedError extends Error {
  readonly messages: { en: string; ko: string };
  constructor(messages: { en: string; ko: string }) {
    super(messages.en);
    this.name = 'LocalizedError';
    this.messages = messages;
  }
}

export function localizedMessage(error: unknown, fallback: { en: string; ko: string }, language: Language = currentLanguage): string {
  return error instanceof LocalizedError ? error.messages[language] : fallback[language];
}
