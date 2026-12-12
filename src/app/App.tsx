import { Suspense, lazy } from 'react';
import { useMessages } from '../i18n';
import { ErrorBoundary } from './ErrorBoundary';
import { Library } from './library/Library';
import { appMessages } from './messages';
import { loadEditor } from './preload';
import { routeHref, useRoute } from './router';
import { ImportLink } from './share/ImportLink';

const Editor = lazy(loadEditor);

function EditorFailure() {
  const t = useMessages(appMessages);
  return (
    <main className="app-failure" role="alert">
      <h1>{t.editorLoadFailedTitle}</h1>
      <p>{t.editorLoadFailedBody}</p>
      <a href={routeHref({ name: 'library' })}>{t.backToVideos}</a>
    </main>
  );
}

function EditorLoading() {
  const t = useMessages(appMessages);
  return <div className="app-loading" role="status" aria-label={t.openingEditor} />;
}

export function App() {
  const route = useRoute();
  if (route.name === 'library') return <Library />;
  if (route.name === 'import') return <ImportLink key={route.payload} payload={route.payload} />;
  return (
    <ErrorBoundary key={route.filmId} fallback={<EditorFailure />}>
      <Suspense fallback={<EditorLoading />}>
        <Editor filmId={route.filmId} />
      </Suspense>
    </ErrorBoundary>
  );
}
