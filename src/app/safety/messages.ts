import { defineMessages } from '../../i18n';

const en = {
  inAppWarning: 'Closing this window can erase your work',
  openInBrowser: 'Open in browser',
  copyAgain: 'Copy again',
  copiedPasteInSafari: 'Link copied. Paste it into Safari',
  pasteInSafariHint: 'Copy the link and paste it into Safari. Photos and music don’t come along.',
  editorWarning: 'Work in this window can be erased',
  libraryWarning: 'Work in this window can be erased. Back it up as a link or file.',
  backUpAsLink: 'Back up as link',
  dismiss: 'Dismiss',
};

export const safetyMessages = defineMessages<typeof en>({
  en,
  ko: {
    inAppWarning: '이 창을 닫으면 작업이 지워질 수 있어요',
    openInBrowser: '브라우저로 열기',
    copyAgain: '다시 복사',
    copiedPasteInSafari: '링크를 복사했어요. Safari에 붙여넣어 주세요',
    pasteInSafariHint: '링크를 복사해서 Safari에 붙여넣어 주세요. 사진과 음악은 따라가지 않아요.',
    editorWarning: '이 창에서는 작업이 지워질 수 있어요',
    libraryWarning: '이 창에서는 작업이 지워질 수 있어요. 링크나 파일로 백업해 두세요.',
    backUpAsLink: '링크로 백업',
    dismiss: '닫기',
  },
});
