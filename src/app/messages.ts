import { defineMessages, type Language } from '../i18n';

/** Text kept in both languages (in state, or thrown as a `LocalizedError`), so what is on screen follows a later language switch. */
export type LocalizedText = Record<Language, string>;

export function inBothLanguages<Messages>(messages: Record<Language, Messages>, pick: (messages: Messages) => string): LocalizedText {
  return { en: pick(messages.en), ko: pick(messages.ko) };
}

const app = {
  editorLoadFailedTitle: 'Couldn’t load the editor',
  editorLoadFailedBody: 'Check your connection and reload. Your videos are saved in this browser.',
  backToVideos: 'Back to my videos',
  openingEditor: 'Opening the editor',
  close: 'Close',
};

export const appMessages = defineMessages<typeof app>({
  en: app,
  ko: {
    editorLoadFailedTitle: '편집기를 불러오지 못했어요',
    editorLoadFailedBody: '연결 상태를 확인하고 새로고침해 주세요. 만들던 영상은 이 브라우저에 저장돼 있어요.',
    backToVideos: '영상 목록으로 돌아가기',
    openingEditor: '편집기를 여는 중',
    close: '닫기',
  },
});

/** Why a leg's route is approximate or missing. */
export type LegNotice = 'routeFailed' | 'straightFallback';

const store = {
  routeFailed: 'Couldn’t load the route',
  straightFallback: 'No route found, so it’s drawn as a straight line',
  saveFailed: 'Couldn’t save your changes',
  videoNotFound: 'Can’t find this video',
  findingRoutes: (done: number, total: number) => `Finding routes ${done}/${total}`,
  routeName: (origin: string, destination: string, more: number) => (more > 0 ? `${origin} → ${destination} + ${more} more` : `${origin} → ${destination}`),
  /** The name every video got before videos were named after their route. */
  legacyUntitled: 'New video',
};

export const storeMessages = defineMessages<typeof store>({
  en: store,
  ko: {
    routeFailed: '경로를 불러오지 못했어요',
    straightFallback: '길을 찾지 못해 직선으로 이었어요',
    saveFailed: '변경 내용을 저장하지 못했어요',
    videoNotFound: '영상을 찾을 수 없어요',
    findingRoutes: (done, total) => `길 찾는 중 ${done}/${total}`,
    routeName: (origin, destination, more) => (more > 0 ? `${origin} → ${destination} 외 ${more}곳` : `${origin} → ${destination}`),
    legacyUntitled: '새 영상',
  },
});
