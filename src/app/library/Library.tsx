import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import type { Film } from '../../core/types';
import { localizedMessage, useLanguage, useMessages, type Language } from '../../i18n';
import { deleteFilm, listFilms, saveFilm } from '../../storage/db';
import { readStorageUsage, requestPersistentStorage, type StorageUsage } from '../../storage/quota';
import { formatBytes, sanitizeFileName } from '../panels/format';
import { preloadEditor } from '../preload';
import { navigate, routeHref } from '../router';
import { forgetLastFilm, readLastFilm, rememberLastFilm } from '../safety/lastFilm';
import { SafetyBanner } from '../safety/SafetyBanner';
import { prepareFilmLink } from '../share/shareFilm';
import { linkShareMessage, useFilmLinkShare, type LinkShareOutcome } from '../share/useFilmLinkShare';
import { Snackbar } from '../Snackbar';
import { forgetFilm, recoverDrafts, useEditor, whenSaved, withAutoName } from '../store';
import { Button, Icon, IconButton, LanguageSwitch } from '../ui';
import { applyUpdate, useUpdateReady } from './appUpdate';
import { importFailedMessage, libraryMessages } from './messages';
import { exactTime, relativeTime } from './relativeTime';
import { RouteSketch } from './RouteSketch';
import './library.css';

const UNDO_WINDOW_MS = 6000;
/** Long enough for the browser to start saving the file before its object URL goes away. */
const DOWNLOAD_URL_LIFETIME_MS = 60_000;
const LINK_PREPARATION_DELAY_MS = 300;
// Phones grey out every file when asked for an extension they do not know, so only desktop pickers get the filter.
const BACKUP_FILE_FILTER = navigator.maxTouchPoints > 0 ? undefined : '.mapreel';

/** Gzip streams and file packing are only needed once a film is exported or brought in. */
const loadBackup = () => import('../../storage/backup');

type LibraryMessages = (typeof libraryMessages)['en'];

interface Notice {
  /** Worked out at render time, so a notice on screen follows a language switch. */
  message: (language: Language) => string;
  tone?: 'danger';
  undo?: () => void;
  /** Runs when the notice goes away without being undone (the deferred, irreversible part of the action). */
  finalize?: () => void;
}

function say(pick: (copy: LibraryMessages) => string): Notice['message'] {
  return (language) => pick(libraryMessages[language]);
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

/** Keeps the remembered film pointing at one that exists, since the landing page offers it without being able to check.
 *  With none remembered (or the remembered one gone) the most recently edited film takes its place. */
function reconcileLastFilm(films: Film[]): void {
  const last = readLastFilm();
  let resumable = last ? films.find((film) => film.id === last.id) : undefined;
  if (last && !resumable) forgetLastFilm(last.id);
  if (!resumable) {
    for (const film of films) if (!film.archived && (!resumable || film.updatedAt > resumable.updatedAt)) resumable = film;
  }
  if (resumable) rememberLastFilm(resumable);
}

function SavedTime({ timestamp, language }: { timestamp: number; language: Language }) {
  return (
    <time dateTime={new Date(timestamp).toISOString()} title={exactTime(timestamp, language)}>
      {relativeTime(timestamp, Date.now(), language)}
    </time>
  );
}

/** The film to pick up again, set apart above the list so returning users see at once that their work is still here. */
const ResumeCard = memo(function ResumeCard({ film }: { film: Film }) {
  const language = useLanguage();
  const copy = libraryMessages[language];
  return (
    <section className="resume" aria-labelledby="resume-heading">
      <a className="resume__open" href={routeHref({ name: 'editor', filmId: film.id })} onPointerEnter={preloadEditor} onFocus={preloadEditor}>
        <RouteSketch film={film} />
        <span className="resume__body">
          <span className="resume__eyebrow" id="resume-heading">
            {copy.continueEditing}
          </span>
          <span className="resume__name">{film.name}</span>
          <span className="resume__meta">
            {copy.stopCount(film.stops.length)} · {copy.savedBefore}
            <SavedTime timestamp={film.updatedAt} language={language} />
            {copy.savedAfter}
          </span>
        </span>
        <Icon name="chevron" size={20} className="resume__go" />
      </a>
    </section>
  );
});

interface FilmCardProps {
  film: Film;
  exporting: boolean;
  onPatch: (film: Film, patch: Partial<Pick<Film, 'pinned' | 'archived'>>) => void;
  onShare: (film: Film) => void;
  onExport: (film: Film) => void;
  onDelete: (film: Film) => void;
}

const FilmCard = memo(function FilmCard({ film, exporting, onPatch, onShare, onExport, onDelete }: FilmCardProps) {
  const language = useLanguage();
  const copy = libraryMessages[language];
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
          <span>{copy.stopCount(stopCount)}</span>
          <SavedTime timestamp={film.updatedAt} language={language} />
        </span>
      </a>
      <div className="film-card__actions">
        {film.archived ? null : (
          <IconButton
            label={film.pinned ? copy.unpin : copy.pin}
            icon="pin"
            aria-pressed={film.pinned}
            onClick={() => onPatch(film, { pinned: !film.pinned })}
          />
        )}
        <IconButton label={copy.copyLink} icon="link" disabled={stopCount === 0} onClick={() => onShare(film)} />
        <IconButton label={copy.exportFile} icon="download" disabled={exporting} onClick={() => onExport(film)} />
        <IconButton label={film.archived ? copy.unarchive : copy.archive} icon="archive" onClick={() => onPatch(film, { archived: !film.archived })} />
        <IconButton label={copy.delete} icon="trash" onClick={() => onDelete(film)} />
      </div>
    </li>
  );
});

export function Library() {
  const language = useLanguage();
  const copy = useMessages(libraryMessages);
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
          // The library is where a film that only reached its draft, or still carries the old default name, shows as it should.
          const current = recoverDrafts(list).map(withAutoName);
          reconcileLastFilm(current);
          setFilms(current);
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
        showNotice({ message: say((messages) => messages.saveChangeFailed), tone: 'danger' });
      });
      if (patch.archived === undefined) return;
      showNotice({
        message: say((messages) => (patch.archived ? messages.archived(film.name) : messages.unarchived(film.name))),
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
        message: say((messages) => messages.deleted(film.name)),
        undo: () => setFilms((list) => (list ? [...list, film] : list)),
        finalize: () => {
          // deleteFilm removes the film first and its media after, so a failure here never leaves a film without its photos.
          deleteFilm(film.id).then(
            () => {
              forgetFilm(film.id);
              refreshStorage();
            },
            (error: unknown) => {
              console.error('Could not delete film', error);
              setFilms((list) => (list && !list.some((candidate) => candidate.id === film.id) ? [...list, film] : list));
              showNotice({ message: say((messages) => messages.deleteFailed(film.name)), tone: 'danger' });
            },
          );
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
          showNotice({ message: say((messages) => messages.exported(fileName)) });
        })
        .catch((error: unknown) => {
          console.error('Could not export film', error);
          showNotice({ message: say((messages) => messages.exportFailed(film.name)), tone: 'danger' });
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
        .then(async ({ importFilmBackup }) => {
          try {
            const film = await importFilmBackup(file);
            setFilms((list) => (list ? [film, ...list] : list));
            refreshStorage();
            requestPersistentStorage();
            showNotice({ message: say((messages) => messages.imported(film.name)) });
          } catch (error) {
            console.error('Could not import film file', error);
            showNotice({ message: (shownLanguage) => localizedMessage(error, importFailedMessage, shownLanguage), tone: 'danger' });
          }
        })
        .catch((error: unknown) => {
          console.error('Could not load the film file reader', error);
          showNotice({ message: (shownLanguage) => importFailedMessage[shownLanguage], tone: 'danger' });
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
          showNotice({ message: say((messages) => messages.createFailed), tone: 'danger' });
        },
      );
  }, [showNotice]);

  const notifyLink = useCallback(
    (_message: string, outcome: LinkShareOutcome) => showNotice({ message: (shownLanguage) => linkShareMessage(outcome, shownLanguage) }),
    [showNotice],
  );
  const linkBackup = useFilmLinkShare(notifyLink);

  useEffect(() => {
    if (!films) return;
    // Packed once the list has settled, so the compact link is at hand the moment a link button is tapped.
    const timer = window.setTimeout(() => {
      for (const film of films) if (film.stops.length > 0) prepareFilmLink(film);
    }, LINK_PREPARATION_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [films]);

  const active = useMemo(() => films?.filter((film) => !film.archived).sort(byRecency) ?? [], [films]);
  const archived = useMemo(() => films?.filter((film) => film.archived).sort(byRecency) ?? [], [films]);
  const resumeFilm = useMemo(() => {
    const lastFilmId = readLastFilm()?.id;
    let resumable = active.find((film) => film.id === lastFilmId);
    if (!resumable) for (const film of active) if (!resumable || film.updatedAt > resumable.updatedAt) resumable = film;
    return resumable ?? null;
  }, [active]);

  const importButton = (
    <Button icon="upload" loading={importing} onClick={() => backupInputRef.current?.click()}>
      <span className="library__import-label">{copy.importFile}</span>
    </Button>
  );
  const renderCard = (film: Film) => (
    <FilmCard
      key={film.id}
      film={film}
      exporting={exportingId === film.id}
      onPatch={patchFilm}
      onShare={linkBackup.share}
      onExport={exportFilm}
      onDelete={removeFilm}
    />
  );

  return (
    <div className="library">
      <header className="library__bar">
        <a className="library__brand" href="../">
          Mapreel
        </a>
        <div className="library__actions">
          <LanguageSwitch />
          {films !== null && films.length > 0 ? importButton : null}
          <Button variant="primary" onClick={createFilm} loading={creating} onPointerEnter={preloadEditor}>
            <Icon name="plus" size={16} />
            {copy.newVideo}
          </Button>
        </div>
      </header>
      <input ref={backupInputRef} hidden type="file" accept={BACKUP_FILE_FILTER} onChange={importFilmFile} />
      <SafetyBanner place="library" film={() => resumeFilm} />

      <main className="library__main">
        {loadFailed ? (
          <div className="library__empty" role="alert">
            <h1>{copy.loadFailedTitle}</h1>
            <p>{copy.loadFailedText}</p>
            <Button onClick={load}>{copy.retry}</Button>
          </div>
        ) : films === null ? null : films.length === 0 ? (
          <div className="library__empty">
            <h1>{copy.emptyTitle}</h1>
            <p>{copy.emptyText}</p>
            <div className="library__actions">
              <Button variant="primary" onClick={createFilm} loading={creating}>
                <Icon name="plus" size={16} />
                {copy.newVideo}
              </Button>
              {importButton}
            </div>
            <p className="library__lost">{copy.lostHint}</p>
          </div>
        ) : (
          <>
            {resumeFilm ? <ResumeCard film={resumeFilm} /> : null}
            <h1 className="library__title">
              {copy.myVideos} <span className="library__count">{active.length}</span>
            </h1>
            {active.length > 0 ? <ul className="library__grid">{active.map(renderCard)}</ul> : <p className="library__hint">{copy.allArchived}</p>}

            {archived.length > 0 ? (
              <section className="library__archived">
                <button type="button" className="library__disclosure" aria-expanded={archivedOpen} onClick={() => setArchivedOpen((open) => !open)}>
                  <Icon name="chevron" size={16} />
                  {copy.archivedCount(archived.length)}
                </button>
                {archivedOpen ? <ul className="library__grid">{archived.map(renderCard)}</ul> : null}
              </section>
            ) : null}
          </>
        )}
      </main>

      {films !== null ? (
        <footer className="library__footer">
          <p>{copy.storageNote}</p>
          {storage ? <p className="library__storage">{copy.storageUsage(formatBytes(storage.usedBytes), formatBytes(storage.freeBytes))}</p> : null}
          <p className="library__storage">{copy.version(__APP_VERSION__)}</p>
        </footer>
      ) : null}

      {linkBackup.fallback}
      {notice ? (
        <Snackbar
          message={notice.message(language)}
          tone={notice.tone}
          actionLabel={notice.undo ? copy.undo : undefined}
          onAction={undoNotice}
          onDismiss={() => showNotice(null)}
        />
      ) : updateReady && !updateDismissed ? (
        <Snackbar message={copy.updateReady} actionLabel={copy.reload} onAction={applyUpdate} onDismiss={() => setUpdateDismissed(true)} />
      ) : null}
    </div>
  );
}
