import { useState } from 'react';
import type { Film } from '../../core/types';
import { CopyLinkDialog } from '../share/CopyLinkDialog';
import { appUrl, copyText, filmLinkUrl, prepareFilmLink } from '../share/shareFilm';
import { useFilmLinkShare } from '../share/useFilmLinkShare';
import { Icon, IconButton } from '../ui';
import { externalBrowserHref, type InAppBrowser } from './inAppBrowser';
import { dismissStorageHint, useStorageRisk } from './storageSafety';
import './safety.css';

interface SafetyBannerProps {
  /** `editor`: the open film can be backed up from the banner itself. `library`: the cards carry the backup buttons. */
  place: 'library' | 'editor';
  /** The film to take along to a real browser or into a backup link, read at the moment the user asks. */
  film: () => Film | null;
}

const PASTE_IN_SAFARI = 'Safari에 붙여넣어 주세요';

/** Warns, where the browser may drop what it stores, that work can be lost, and offers the way to keep it.
 *  Renders nothing in an ordinary browser. */
export function SafetyBanner({ place, film }: SafetyBannerProps) {
  const risk = useStorageRisk();
  // Replaces the warning once the user acted on it.
  const [outcome, setOutcome] = useState<string | null>(null);
  const [pasteUrl, setPasteUrl] = useState<string | null>(null);
  const linkBackup = useFilmLinkShare(setOutcome);
  if (!risk) return null;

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
    void copyText(url).then((copied) => (copied ? setOutcome(`링크를 복사했어요. ${PASTE_IN_SAFARI}`) : setPasteUrl(url)));
  };

  if (risk.kind === 'in-app') {
    return (
      <div className="safety-banner" role="status">
        <Icon name="warning" size={14} />
        <p className="safety-banner__text">{outcome ?? '이 창을 닫으면 작업이 지워질 수 있어요'}</p>
        <button type="button" className="safety-banner__action" onPointerDown={prepareLink} onFocus={prepareLink} onClick={() => leaveForBrowser(risk.browser)}>
          {outcome === null ? '브라우저로 열기' : '다시 복사'}
        </button>
        <CopyLinkDialog url={pasteUrl} hint={`링크를 복사해서 ${PASTE_IN_SAFARI}. 사진과 음악은 따라가지 않아요.`} onClose={() => setPasteUrl(null)} />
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
      <p className="safety-banner__text">
        {outcome ?? (place === 'editor' ? '이 창에서는 작업이 지워질 수 있어요' : '이 창에서는 작업이 지워질 수 있어요. 링크나 파일로 백업해 두세요.')}
      </p>
      {place === 'editor' ? (
        <button type="button" className="safety-banner__action" onPointerDown={prepareLink} onFocus={prepareLink} onClick={backUp}>
          링크로 백업
        </button>
      ) : null}
      <IconButton label="닫기" icon="close" size="sm" onClick={dismissStorageHint} />
      {linkBackup.fallback}
    </div>
  );
}
