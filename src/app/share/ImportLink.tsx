import { useEffect, useState } from 'react';
import { localizedMessage, useLanguage } from '../../i18n';
import { navigate, routeHref } from '../router';
import { filmLinkErrors, shareMessages } from './messages';
import { importFilmLink } from './shareFilm';

/** The page behind a link backup: stores the film the link carries, then moves into the editor in its place. */
export function ImportLink({ payload }: { payload: string }) {
  const language = useLanguage();
  const copy = shareMessages[language];
  // Wrapped so a null failure stays distinguishable from a thrown null.
  const [failure, setFailure] = useState<{ error: unknown } | null>(null);

  useEffect(() => {
    let current = true;
    importFilmLink(payload).then(
      (filmId) => {
        // Replaces this entry, so going back or reloading does not open the link a second time.
        if (current) navigate({ name: 'editor', filmId }, true);
      },
      (error: unknown) => {
        console.error('Could not open the film link', error);
        if (current) setFailure({ error });
      },
    );
    return () => {
      current = false;
    };
  }, [payload]);

  if (failure === null) return <div className="app-loading" role="status" aria-label={copy.openingLink} />;
  return (
    <main className="app-failure" role="alert">
      <h1>{copy.cannotOpenLink}</h1>
      <p>{localizedMessage(failure.error, filmLinkErrors.saveFailed, language)}</p>
      <a href={routeHref({ name: 'library' })}>{copy.goToLibrary}</a>
    </main>
  );
}
