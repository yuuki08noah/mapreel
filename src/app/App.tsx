import { Suspense, lazy } from 'react';
import { ErrorBoundary } from './ErrorBoundary';
import { Library } from './library/Library';
import { loadEditor } from './preload';
import { routeHref, useRoute } from './router';
import { ImportLink } from './share/ImportLink';

const Editor = lazy(loadEditor);

const editorFailure = (
  <main className="app-failure" role="alert">
    <h1>편집기를 불러오지 못했어요</h1>
    <p>연결 상태를 확인하고 새로고침해 주세요. 만들던 영상은 이 브라우저에 저장돼 있어요.</p>
    <a href={routeHref({ name: 'library' })}>영상 목록으로 돌아가기</a>
  </main>
);

export function App() {
  const route = useRoute();
  if (route.name === 'library') return <Library />;
  if (route.name === 'import') return <ImportLink key={route.payload} payload={route.payload} />;
  return (
    <ErrorBoundary key={route.filmId} fallback={editorFailure}>
      <Suspense fallback={<div className="app-loading" role="status" aria-label="편집기를 여는 중" />}>
        <Editor filmId={route.filmId} />
      </Suspense>
    </ErrorBoundary>
  );
}
