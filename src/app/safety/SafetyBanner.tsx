import { useCallback, useState } from 'react';
import type { Film } from '../../core/types';
import { useLanguage } from '../../i18n';
import { CopyLinkDialog } from '../share/CopyLinkDialog';
import { appUrl, copyText, filmLinkUrl, prepareFilmLink } from '../share/shareFilm';
import { linkShareMessage, useFilmLinkShare, type LinkShareOutcome } from '../share/useFilmLinkShare';
import { Icon, IconButton } from '../ui';
import { externalBrowserHref, type InAppBrowser } from './inAppBrowser';
import { safetyMessages } from './messages';
import { dismissStorageHint, useStorageRisk } from './storageSafety';
import './safety.css';

interface SafetyBannerProps {
  /** `editor`: the open film can be backed up from the banner itself. `library`: the cards carry the backup buttons. */
  place: 'library' | 'editor';
  /** The film to take along to a real browser or into a backup link, read at the moment the user asks. */
  film: () => Film | null;
}

/** What the user did about the warning; kept as a kind so the text follows a language switch. */
type Outcome = LinkShareOutcome | 'copied-for-safari';

/** Warns, where the browser may drop what it stores, that work can be lost, and offers the way to keep it.
 *  Renders nothing in an ordinary browser. */
export function SafetyBanner({ place, film }: SafetyBannerProps) {
  const risk = useStorageRisk();
  const language = useLanguage();
  const copy = safetyMessages[language];
  // Replaces the warning once the user acted on it.
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [pasteUrl, setPasteUrl] = useState<string | null>(null);
  const showShareOutcome = useCallback((_message: string, shared: LinkShareOutcome) => setOutcome(shared), []);
  const linkBackup = useFilmLinkShare(showShareOutcome);
  if (!risk) return null;

  const outcomeText = outcome === null ? null : outcome === 'copied-for-safari' ? copy.copiedPasteInSafari : linkShareMessage(outcome, language);

  // Only a film with stops is worth carrying in a link.
  const filmToKeep = (): Film | null => {
    const current = film();
    return current && current.stops.length > 0 ? current : null;
  };
  const prepareLink = () => {
    const current = filmToKeep();
    if (current) prepareFilmLink(current);
  };

  const leaveForBrowser = (browser: InAppBrowser) => {
    const current = filmToKeep();
    // The film travels inside the link, since the other browser has none of this one's storage.
    const url = current ? filmLinkUrl(current) : appUrl();
    const externalHref = externalBrowserHref(browser, url);
    if (externalHref !== null) {
      window.location.href = externalHref;
      return;
    }
    void copyText(url).then((copied) => (copied ? setOutcome('copied-for-safari') : setPasteUrl(url)));
  };

  if (risk.kind === 'in-app') {
    return (
      <div className="safety-banner" role="status">
        <Icon name="warning" size={14} />
        <p className="safety-banner__text">{outcomeText ?? copy.inAppWarning}</p>
        <button type="button" className="safety-banner__action" onPointerDown={prepareLink} onFocus={prepareLink} onClick={() => leaveForBrowser(risk.browser)}>
          {outcome === null ? copy.openInBrowser : copy.copyAgain}
        </button>
        <CopyLinkDialog url={pasteUrl} hint={copy.pasteInSafariHint} onClose={() => setPasteUrl(null)} />
      </div>
    );
  }

  const backUp = () => {
    const current = filmToKeep();
    if (current) linkBackup.share(current);
  };

  return (
    <div className="safety-banner" data-tone="soft" role="status">
      <Icon name="info" size={14} />
      <p className="safety-banner__text">{outcomeText ?? (place === 'editor' ? copy.editorWarning : copy.libraryWarning)}</p>
      {place === 'editor' ? (
        <button type="button" className="safety-banner__action" onPointerDown={prepareLink} onFocus={prepareLink} onClick={backUp}>
          {copy.backUpAsLink}
        </button>
      ) : null}
      <IconButton label={copy.dismiss} icon="close" size="sm" onClick={dismissStorageHint} />
      {linkBackup.fallback}
    </div>
  );
}
