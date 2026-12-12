import { useCallback, useState, type ReactNode } from 'react';
import type { Film } from '../../core/types';
import { messagesFor, useMessages, type Language } from '../../i18n';
import { CopyLinkDialog } from './CopyLinkDialog';
import { shareMessages } from './messages';
import { shareFilmLink } from './shareFilm';

/** How a link left the page, for callers that keep showing the outcome across a language switch. */
export type LinkShareOutcome = 'copied' | 'shared';

export function linkShareMessage(outcome: LinkShareOutcome, language?: Language): string {
  const copy = messagesFor(shareMessages, language);
  return outcome === 'copied' ? copy.linkCopied : copy.linkShared;
}

interface FilmLinkShare {
  /** Sends the film's link to the share sheet or the clipboard and tells how it went through `notify`. */
  share: (film: Film) => void;
  /** Must be rendered: the dialog that shows the link for copying by hand where neither way out worked. */
  fallback: ReactNode;
}

/** Link backup for one component. `notify` should keep its identity between renders so `share` keeps its own. */
export function useFilmLinkShare(notify: (message: string, outcome: LinkShareOutcome) => void): FilmLinkShare {
  const copy = useMessages(shareMessages);
  const [manualUrl, setManualUrl] = useState<string | null>(null);
  const share = useCallback(
    (film: Film) => {
      void shareFilmLink(film).then((result) => {
        if (result.kind === 'manual') setManualUrl(result.url);
        else if (result.kind !== 'cancelled') notify(linkShareMessage(result.kind), result.kind);
      });
    },
    [notify],
  );
  const fallback = <CopyLinkDialog url={manualUrl} hint={copy.manualCopyHint} onClose={() => setManualUrl(null)} />;
  return { share, fallback };
}
