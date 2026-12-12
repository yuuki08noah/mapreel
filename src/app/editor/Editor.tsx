import { useEffect, useState, type CSSProperties } from 'react';
import { canonicalViewport } from '../../core/defaults';
import { useLanguage, useMessages } from '../../i18n';
import { appMessages } from '../messages';
import { routeHref } from '../router';
import { Snackbar } from '../Snackbar';
import { useEditor } from '../store';
import { editorMessages } from './messages';
import { Sidebar } from './Sidebar';
import { Stage } from './Stage';
import { releaseThumbUrls } from './thumbs';
import { TopBar } from './TopBar';
import { useShortcuts } from './useShortcuts';
import './editor.css';

const ERROR_VISIBLE_MS = 8000;

function ErrorNotice() {
  const language = useLanguage();
  const error = useEditor((state) => state.error);
  useEffect(() => {
    if (!error) return;
    const timer = window.setTimeout(useEditor.getState().dismissError, ERROR_VISIBLE_MS);
    return () => window.clearTimeout(timer);
  }, [error]);
  return error ? <Snackbar tone="danger" message={error[language]} onDismiss={useEditor.getState().dismissError} /> : null;
}

export default function Editor({ filmId }: { filmId: string }) {
  const t = useMessages(editorMessages);
  const backToVideos = useMessages(appMessages).backToVideos;
  const loaded = useEditor((state) => state.film?.id === filmId);
  const aspect = useEditor((state) => state.film?.settings.aspect ?? '16:9');
  const drawing = useEditor((state) => state.drawingLegId !== null);
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    let current = true;
    const { openFilm, closeFilm } = useEditor.getState();
    openFilm(filmId).then(
      () => {
        if (current && useEditor.getState().film?.id !== filmId) setMissing(true);
      },
      (error: unknown) => {
        console.error('Could not open film', error);
        if (current) setMissing(true);
      },
    );
    return () => {
      current = false;
      closeFilm();
      releaseThumbUrls();
    };
  }, [filmId]);

  useShortcuts();

  if (missing) {
    return (
      <main className="app-failure">
        <h1>{t.videoMissingTitle}</h1>
        <p>{t.videoMissingBody}</p>
        <a href={routeHref({ name: 'library' })}>{backToVideos}</a>
      </main>
    );
  }
  if (!loaded) return <div className="app-loading" role="status" aria-label={t.openingVideo} />;

  // The narrow layout sizes the bottom sheet around the stage, which takes the film's shape.
  const viewport = canonicalViewport(aspect);

  return (
    <div className="editor" data-drawing={drawing || undefined} style={{ '--film-ratio': viewport.width / viewport.height } as CSSProperties}>
      <TopBar />
      <Sidebar />
      <Stage />
      <ErrorNotice />
    </div>
  );
}
