import { defineMessages, type Language } from '../../i18n';

const en = {
  close: 'Close',
  increase: (label: string) => `Increase ${label}`,
  decrease: (label: string) => `Decrease ${label}`,
  language: 'Language',
};

export const uiMessages = defineMessages<typeof en>({
  en,
  ko: {
    close: '닫기',
    increase: (label: string) => `${label} 늘리기`,
    decrease: (label: string) => `${label} 줄이기`,
    language: '언어',
  },
});

/** The language switch names each language the same way whatever the current one is. */
export const LANGUAGE_SHORT_LABELS: Record<Language, string> = { en: 'EN', ko: '한' };
