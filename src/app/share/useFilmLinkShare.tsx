import { useCallback, useState, type ReactNode } from 'react';
import type { Film } from '../../core/types';
import { CopyLinkDialog } from './CopyLinkDialog';
import { LINK_OMITS_MEDIA, shareFilmLink } from './shareFilm';

interface FilmLinkShare {
  /** Sends the film's link to the share sheet or the clipboard and tells how it went through `notify`. */
  share: (film: Film) => void;
  /** Must be rendered: the dialog that shows the link for copying by hand where neither way out worked. */
  fallback: ReactNode;
}

/** Link backup for one component. `notify` should keep its identity between renders so `share` keeps its own. */
export function useFilmLinkShare(notify: (message: string) => void): FilmLinkShare {
  const [manualUrl, setManualUrl] = useState<string | null>(null);
  const share = useCallback(
    (film: Film) => {
      void shareFilmLink(film).then((result) => {
        if (result.kind === 'manual') setManualUrl(result.url);
        else if (result.kind === 'copied') notify(`링크를 복사했어요 · ${LINK_OMITS_MEDIA}`);
        else if (result.kind === 'shared') notify('사진과 음악은 링크에 담기지 않아요');
      });
    },
    [notify],
  );
  const fallback = <CopyLinkDialog url={manualUrl} hint="이 링크를 메모나 메신저에 보관해 두세요. 사진과 음악은 담기지 않아요." onClose={() => setManualUrl(null)} />;
  return { share, fallback };
}
