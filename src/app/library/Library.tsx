import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import type { Film } from '../../core/types';
import { deleteFilm, listFilms, saveFilm } from '../../storage/db';
import { readStorageUsage, requestPersistentStorage, type StorageUsage } from '../../storage/quota';
import { formatBytes, sanitizeFileName } from '../panels/format';
import { preloadEditor } from '../preload';
import { navigate, routeHref } from '../router';
import { Snackbar } from '../Snackbar';
import { useEditor, whenSaved } from '../store';
import { Button, Icon, IconButton } from '../ui';
import { applyUpdate, useUpdateReady } from './appUpdate';
import { relativeTime } from './relativeTime';
import { RouteSketch } from './RouteSketch';
import './library.css';

const UNDO_WINDOW_MS = 6000;
/** Long enough for the browser to start saving the file before its object URL goes away. */
const DOWNLOAD_URL_LIFETIME_MS = 60_000;
// Phones grey out every file when asked for an extension they do not know, so only desktop pickers get the filter.
const BACKUP_FILE_FILTER = navigator.maxTouchPoints > 0 ? undefined : '.mapreel';

/** Gzip streams and file packing are only needed once a film is exported or brought in. */
const loadBackup = () => import('../../storage/backup');

interface Notice {
  message: string;
  tone?: 'danger';
  undo?: () => void;
  /** Runs when the notice goes away without being undone (the deferred, irreversible part of the action). */
  finalize?: () => void;
}

function byRecency(first: Film, second: Film): number {
  return Number(second.pinned) - Number(first.pinned) || second.updatedAt - first.updatedAt;
}

function saveBlobAs(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), DOWNLOAD_URL_LIFETIME_MS);
}

const dateFormat = new Intl.DateTimeFormat('ko', { dateStyle: 'medium', timeStyle: 'short' });

interface FilmCardProps {
  film: Film;
  exporting: boolean;
  onPatch: (film: Film, patch: Partial<Pick<Film, 'pinned' | 'archived'>>) => void;
  onExport: (film: Film) => void;
  onDelete: (film: Film) => void;
}

const FilmCard = memo(function FilmCard({ film, exporting, onPatch, onExport, onDelete }: FilmCardProps) {
  const stopCount = film.stops.length;
  return (
    <li className="film-card" data-pinned={film.pinned || undefined}>
      <a className="film-card__open" href={routeHref({ name: 'editor', filmId: film.id })} onPointerEnter={preloadEditor} onFocus={preloadEditor}>
        <RouteSketch film={film} />
        <span className="film-card__name">
          {film.pinned ? <Icon name="pin" size={14} /> : null}
          <span>{film.name}</span>
        </span>
        <span className="film-card__meta">
          <span>{stopCount > 0 ? `장소 ${stopCount}곳` : '장소 없음'}</span>
          <time dateTime={new Date(film.updatedAt).toISOString()} title={dateFormat.format(film.updatedAt)}>
            {relativeTime(film.updatedAt)}
          </time>
        </span>
      </a>
      <div className="film-card__actions">
        {film.archived ? null : (
          <IconButton
            label={film.pinned ? '고정 해제' : '맨 위에 고정'}
            icon="pin"
            aria-pressed={film.pinned}
            onClick={() => onPatch(film, { pinned: !film.pinned })}
          />
        )}
        <IconButton label="파일로 내보내기" icon="download" disabled={exporting} onClick={() => onExport(film)} />
        <IconButton label={film.archived ? '보관함에서 꺼내기' : '보관'} icon="archive" onClick={() => onPatch(film, { archived: !film.archived })} />
        <IconButton label="삭제" icon="trash" onClick={() => onDelete(film)} />
      </div>
    </li>
  );
});

export function Library() {
  const [films, setFilms] = useState<Film[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [creating, setCreating] = useState(false);
  const [importing, setImporting] = useState(false);
  const [exportingId, setExportingId] = useState<string | null>(null);
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [storage, setStorage] = useState<StorageUsage | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const noticeRef = useRef<Notice | null>(null);
  const noticeTimer = useRef<number | undefined>(undefined);
  const backupInputRef = useRef<HTMLInputElement | null>(null);
  const updateReady = useUpdateReady();
  const [updateDismissed, setUpdateDismissed] = useState(false);

  const showNotice = useCallback((next: Notice | null) => {
    window.clearTimeout(noticeTimer.current);
    noticeRef.current?.finalize?.();
    noticeRef.current = next;
    setNotice(next);
    if (next) noticeTimer.current = window.setTimeout(() => showNotice(null), UNDO_WINDOW_MS);
  }, []);

  const undoNotice = useCallback(() => {
    const current = noticeRef.current;
    window.clearTimeout(noticeTimer.current);
    noticeRef.current = null;
    setNotice(null);
    current?.undo?.();
  }, []);

  const refreshStorage = useCallback(() => {
    void readStorageUsage().then(setStorage);
  }, []);

  const load = useCallback(() => {
    setLoadFailed(false);
    whenSaved()
      .then(listFilms)
      .then(
        (list) => {
          setFilms(list);
          refreshStorage();
        },
        (error: unknown) => {
          console.error('Could not list films', error);
          setLoadFailed(true);
        },
      );
  }, [refreshStorage]);

  useEffect(() => {
    load();
    // A pending delete must not be lost when the page goes away or the library unmounts mid-countdown.
    const settle = () => {
      window.clearTimeout(noticeTimer.current);
      noticeRef.current?.finalize?.();
      noticeRef.current = null;
    };
    window.addEventListener('pagehide', settle);
    return () => {
      window.removeEventListener('pagehide', settle);
      settle();
    };
  }, [load]);

  const replaceFilm = useCallback((next: Film) => {
    setFilms((list) => list?.map((film) => (film.id === next.id ? next : film)) ?? null);
  }, []);

  const patchFilm = useCallback<FilmCardProps['onPatch']>(
    (film, patch) => {
      const next = { ...film, ...patch };
      replaceFilm(next);
      saveFilm(next).catch(() => {
        replaceFilm(film);
        showNotice({ message: '변경을 저장하지 못했어요', tone: 'danger' });
      });
      if (patch.archived === undefined) return;
      showNotice({
        message: patch.archived ? `'${film.name}' 영상을 보관했어요` : `'${film.name}' 영상을 꺼냈어요`,
        undo: () => {
          replaceFilm(film);
          void saveFilm(film);
        },
      });
    },
    [replaceFilm, showNotice],
  );

  const removeFilm = useCallback<FilmCardProps['onDelete']>(
    (film) => {
      setFilms((list) => list?.filter((candidate) => candidate.id !== film.id) ?? null);
      showNotice({
        message: `'${film.name}' 영상을 삭제했어요`,
        undo: () => setFilms((list) => (list ? [...list, film] : list)),
        finalize: () => {
          // deleteFilm removes the film first and its media after, so a failure here never leaves a film without its photos.
          deleteFilm(film.id).then(refreshStorage, (error: unknown) => {
            console.error('Could not delete film', error);
            setFilms((list) => (list && !list.some((candidate) => candidate.id === film.id) ? [...list, film] : list));
            showNotice({ message: `'${film.name}' 영상을 삭제하지 못했어요`, tone: 'danger' });
          });
        },
      });
    },
    [refreshStorage, showNotice],
  );

  const exportFilm = useCallback<FilmCardProps['onExport']>(
    (film) => {
      setExportingId(film.id);
      loadBackup()
        .then(async ({ BACKUP_FILE_EXTENSION, exportFilmBackup }) => {
          const fileName = `${sanitizeFileName(film.name)}${BACKUP_FILE_EXTENSION}`;
          saveBlobAs(await exportFilmBackup(film.id), fileName);
          showNotice({ message: `'${fileName}' 파일로 내보냈어요` });
        })
        .catch((error: unknown) => {
          console.error('Could not export film', error);
          showNotice({ message: `'${film.name}' 영상을 내보내지 못했어요`, tone: 'danger' });
        })
        .finally(() => setExportingId(null));
    },
    [showNotice],
  );

  const importFilmFile = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.currentTarget.files?.[0];
      // Cleared so choosing the same file again still fires a change event.
      event.currentTarget.value = '';
      if (!file) return;
      setImporting(true);
      loadBackup()
        .then(async ({ BackupFileError, importFilmBackup }) => {
          try {
            const film = await importFilmBackup(file);
            setFilms((list) => (list ? [film, ...list] : list));
            refreshStorage();
            requestPersistentStorage();
            showNotice({ message: `'${film.name}' 영상을 불러왔어요` });
          } catch (error) {
            console.error('Could not import film file', error);
            showNotice({ message: error instanceof BackupFileError ? error.message : '파일을 불러오지 못했어요', tone: 'danger' });
          }
        })
        .catch((error: unknown) => {
          console.error('Could not load the film file reader', error);
          showNotice({ message: '파일을 불러오지 못했어요', tone: 'danger' });
        })
        .finally(() => setImporting(false));
    },
    [refreshStorage, showNotice],
  );

  const createFilm = useCallback(() => {
    setCreating(true);
    preloadEditor();
    useEditor
      .getState()
      .createFilm()
      .then(
        (filmId) => {
          requestPersistentStorage();
          navigate({ name: 'editor', filmId });
        },
        (error: unknown) => {
          console.error('Could not create film', error);
          setCreating(false);
          showNotice({ message: '새 영상을 만들지 못했어요', tone: 'danger' });
        },
      );
  }, [showNotice]);

  const active = useMemo(() => films?.filter((film) => !film.archived).sort(byRecency) ?? [], [films]);
  const archived = useMemo(() => films?.filter((film) => film.archived).sort(byRecency) ?? [], [films]);

  const importButton = (
    <Button icon="upload" loading={importing} onClick={() => backupInputRef.current?.click()}>
      파일 불러오기
    </Button>
  );
  const renderCard = (film: Film) => (
    <FilmCard key={film.id} film={film} exporting={exportingId === film.id} onPatch={patchFilm} onExport={exportFilm} onDelete={removeFilm} />
  );

  return (
    <div className="library">
      <header className="library__bar">
        <a className="library__brand" href="../">
          Mapreel
        </a>
        <div className="library__actions">
          {films !== null && films.length > 0 ? importButton : null}
          <Button variant="primary" onClick={createFilm} loading={creating} onPointerEnter={preloadEditor}>
            <Icon name="plus" size={16} />새 영상
          </Button>
        </div>
      </header>
      <input ref={backupInputRef} hidden type="file" accept={BACKUP_FILE_FILTER} onChange={importFilmFile} />

      <main className="library__main">
        {loadFailed ? (
          <div className="library__empty" role="alert">
            <h1>영상 목록을 불러오지 못했어요</h1>
            <p>브라우저 저장소를 읽을 수 없어요. 잠시 뒤에 다시 시도해 주세요.</p>
            <Button onClick={load}>다시 시도</Button>
          </div>
        ) : films === null ? null : films.length === 0 ? (
          <div className="library__empty">
            <h1>아직 만든 영상이 없어요</h1>
            <p>장소를 두 곳 이상 고르면 지도 위에 경로가 그려져요. 완성한 영상은 MP4 파일로 내려받을 수 있어요.</p>
            <div className="library__actions">
              <Button variant="primary" onClick={createFilm} loading={creating}>
                <Icon name="plus" size={16} />새 영상
              </Button>
              {importButton}
            </div>
          </div>
        ) : (
          <>
            <h1 className="library__title">
              내 영상 <span className="library__count">{active.length}</span>
            </h1>
            {active.length > 0 ? <ul className="library__grid">{active.map(renderCard)}</ul> : <p className="library__hint">모든 영상이 보관함에 있어요.</p>}

            {archived.length > 0 ? (
              <section className="library__archived">
                <button type="button" className="library__disclosure" aria-expanded={archivedOpen} onClick={() => setArchivedOpen((open) => !open)}>
                  <Icon name="chevron" size={16} />
                  보관한 영상 {archived.length}개
                </button>
                {archivedOpen ? <ul className="library__grid">{archived.map(renderCard)}</ul> : null}
              </section>
            ) : null}
          </>
        )}
      </main>

      {films !== null ? (
        <footer className="library__footer">
          <p>영상과 사진은 이 브라우저에만 저장돼요. 파일로 내보내 두면 다른 기기에서도 불러올 수 있어요.</p>
          {storage ? (
            <p className="library__storage">
              저장 공간 {formatBytes(storage.usedBytes)} 사용 · {formatBytes(storage.freeBytes)} 남음
            </p>
          ) : null}
        </footer>
      ) : null}

      {notice ? (
        <Snackbar
          message={notice.message}
          tone={notice.tone}
          actionLabel={notice.undo ? '되돌리기' : undefined}
          onAction={undoNotice}
          onDismiss={() => showNotice(null)}
        />
      ) : updateReady && !updateDismissed ? (
        <Snackbar message="새 버전이 있어요" actionLabel="새로고침" onAction={applyUpdate} onDismiss={() => setUpdateDismissed(true)} />
      ) : null}
    </div>
  );
}
