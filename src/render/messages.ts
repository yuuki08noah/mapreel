import { defineMessages } from '../i18n';

/** Text the overlay draws into every frame; read at draw time so the preview follows a language switch. */
export const OVERLAY_MESSAGES = defineMessages({
  en: { distance: 'Distance', stops: 'Stops', countries: 'Countries' },
  ko: { distance: '이동 거리', stops: '장소', countries: '나라' },
});

export const EXPORT_FILE_MESSAGES = defineMessages({
  en: { mp4Description: 'MP4 video' },
  ko: { mp4Description: 'MP4 영상' },
});
