import { useEffect, useState, type CSSProperties } from 'react';
import { canonicalViewport } from '../../core/defaults';
import { routeHref } from '../router';
import { Snackbar } from '../Snackbar';
import { useEditor } from '../store';
import { Sidebar } from './Sidebar';
import { Stage } from './Stage';
import { releaseThumbUrls } from './thumbs';
import { TopBar } from './TopBar';
import { useShortcuts } from './useShortcuts';
import './editor.css';

const ERROR_VISIBLE_MS = 8000;

function ErrorNotice() {
  const error = useEditor((state) => state.error);
  useEffect(() => {
    if (!error) return;
    const timer = window.setTimeout(useEditor.getState().dismissError, ERROR_VISIBLE_MS);
    return () => window.clearTimeout(timer);
  }, [error]);
  return error ? <Snackbar tone="danger" message={error} onDismiss={useEditor.getState().dismissError} /> : null;
}

export default function Editor({ filmId }: { filmId: string }) {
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
        <h1>영상을 열 수 없어요</h1>
        <p>지워졌거나 이 브라우저에 저장되지 않은 영상이에요.</p>
        <a href={routeHref({ name: 'library' })}>영상 목록으로 돌아가기</a>
      </main>
    );
  }
  if (!loaded) return <div className="app-loading" role="status" aria-label="영상을 여는 중" />;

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
