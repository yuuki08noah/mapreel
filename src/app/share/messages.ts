import { defineMessages } from '../../i18n';

const en = {
  /** Shown wherever a link is offered: what the link leaves behind. */
  linkOmitsMedia: 'Photos and music not included',
  linkCopied: 'Link copied. Photos and music aren’t included',
  linkShared: 'Photos and music aren’t in the link',
  manualCopyHint: 'Keep this link in your notes or a chat. Photos and music aren’t included.',
  copyLinkTitle: 'Copy link',
  copy: 'Copy',
  copied: 'Copied',
  filmLinkLabel: 'Video link',
  openingLink: 'Opening the video from the link',
  cannotOpenLink: 'Can’t open this link',
  goToLibrary: 'Go to your videos',
};

export const shareMessages = defineMessages<typeof en>({
  en,
  ko: {
    linkOmitsMedia: '사진·음악 제외',
    linkCopied: '링크를 복사했어요 · 사진·음악 제외',
    linkShared: '사진과 음악은 링크에 담기지 않아요',
    manualCopyHint: '이 링크를 메모나 메신저에 보관해 두세요. 사진과 음악은 담기지 않아요.',
    copyLinkTitle: '링크 복사',
    copy: '복사',
    copied: '복사했어요',
    filmLinkLabel: '영상 링크',
    openingLink: '링크에서 영상을 불러오는 중',
    cannotOpenLink: '링크를 열 수 없어요',
    goToLibrary: '영상 목록으로 가기',
  },
});

export const filmLinkErrors = {
  damaged: { en: 'This link is cut off or damaged. Copy the whole link again', ko: '링크가 잘렸거나 손상됐어요. 링크 전체를 다시 복사해 주세요' },
  tooNew: { en: 'This link was made with a newer Mapreel. Reload, then open it again', ko: '더 새로운 Mapreel에서 만든 링크예요. 새로고침한 뒤 다시 열어 주세요' },
  unsupported: { en: 'This browser can’t open the link', ko: '이 브라우저에서는 링크를 열 수 없어요' },
  saveFailed: { en: 'Couldn’t save the video. Check your browser storage', ko: '영상을 저장하지 못했어요. 브라우저 저장 공간을 확인해 주세요' },
};
