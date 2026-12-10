import { useEffect, useState } from 'react';
import { navigate, routeHref } from '../router';
import { FilmLinkError } from './filmLink';
import { importFilmLink } from './shareFilm';

/** The page behind a link backup: stores the film the link carries, then moves into the editor in its place. */
export function ImportLink({ payload }: { payload: string }) {
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    importFilmLink(payload).then(
      (filmId) => {
        // Replaces this entry, so going back or reloading does not open the link a second time.
        if (current) navigate({ name: 'editor', filmId }, true);
      },
      (error: unknown) => {
        console.error('Could not open the film link', error);
        if (current) setFailure(error instanceof FilmLinkError ? error.message : '영상을 저장하지 못했어요. 브라우저 저장 공간을 확인해 주세요');
      },
    );
    return () => {
      current = false;
    };
  }, [payload]);

  if (failure === null) return <div className="app-loading" role="status" aria-label="링크에서 영상을 불러오는 중" />;
  return (
    <main className="app-failure" role="alert">
      <h1>링크를 열 수 없어요</h1>
      <p>{failure}</p>
      <a href={routeHref({ name: 'library' })}>영상 목록으로 가기</a>
    </main>
  );
}
