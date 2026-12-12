import { useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { LocalizedError, getLanguage, localizedMessage, useLanguage } from '../../i18n';
import { searchPlaces, type Place } from '../../services/geocode';
import { importPhotos, importTrack, parseGoogleMapsUrl } from '../../services/importers';
import { inBothLanguages, type LocalizedText } from '../messages';
import { editorSession, useEditor } from '../store';
import { Button, Icon } from '../ui';
import { editorMessages } from './messages';

type ImportKind = 'photos' | 'track' | 'link';

/** Kept in both languages so a summary already on screen follows a language switch. */
type ImportMessage = { failed: false; text: LocalizedText } | { failed: true; error: unknown; fallback: LocalizedText };

const TRACK_FILE_TYPES = '.gpx,.kml,.geojson,.json,.tcx,application/gpx+xml,application/vnd.google-earth.kml+xml,application/geo+json';

export function ImportActions() {
  const language = useLanguage();
  const t = editorMessages[language];
  const [busy, setBusy] = useState<ImportKind | null>(null);
  const [message, setMessage] = useState<ImportMessage | null>(null);
  const [linkOpen, setLinkOpen] = useState(false);
  const [link, setLink] = useState('');
  const photoInput = useRef<HTMLInputElement>(null);
  const trackInput = useRef<HTMLInputElement>(null);

  /** Runs one import; `task` resolves to the summary shown afterwards, or to null when the film it started in is gone. */
  const run = async (kind: ImportKind, fallback: LocalizedText, task: (session: number) => Promise<LocalizedText | null>) => {
    // Taken before any reading starts: by the time a file is parsed and its places are named, another film may be open.
    const session = editorSession();
    setBusy(kind);
    setMessage(null);
    try {
      const text = await task(session);
      if (text) setMessage({ failed: false, text });
    } catch (error) {
      console.error('Import failed', error);
      setMessage({ failed: true, error, fallback });
    } finally {
      setBusy(null);
    }
  };

  const takeFiles = (event: ChangeEvent<HTMLInputElement>): File[] => {
    const files = Array.from(event.currentTarget.files ?? []);
    // Cleared so choosing the same file again still fires a change event.
    event.currentTarget.value = '';
    return files;
  };

  const importPhotoFiles = (event: ChangeEvent<HTMLInputElement>) => {
    const files = takeFiles(event);
    if (files.length === 0) return;
    void run('photos', inBothLanguages(editorMessages, (messages) => messages.photosUnreadable), async (session) => {
      const { stops, photos, unplaced } = await importPhotos(files);
      if (stops.length === 0) throw new LocalizedError(inBothLanguages(editorMessages, (messages) => messages.noGeotaggedPhotos));
      if (!(await useEditor.getState().addImported(stops, undefined, photos, session))) return null;
      return inBothLanguages(editorMessages, (messages) => messages.photosImported(photos.length, stops.length, unplaced.length));
    });
  };

  const importTrackFile = (event: ChangeEvent<HTMLInputElement>) => {
    const [file] = takeFiles(event);
    if (!file) return;
    void run('track', inBothLanguages(editorMessages, (messages) => messages.fileUnreadable), async (session) => {
      const { stops, legGeometries } = await importTrack(file);
      if (stops.length === 0) throw new LocalizedError(inBothLanguages(editorMessages, (messages) => messages.noRouteInFile));
      if (!(await useEditor.getState().addImported(stops, legGeometries, undefined, session))) return null;
      return inBothLanguages(editorMessages, (messages) => messages.stopsAdded(stops.length));
    });
  };

  const importLink = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const url = link.trim();
    if (!url || busy) return;
    void run('link', inBothLanguages(editorMessages, (messages) => messages.linkUnreadable), async (session) => {
      const entries = await parseGoogleMapsUrl(url);
      if (entries.length === 0) throw new LocalizedError(inBothLanguages(editorMessages, (messages) => messages.noPlacesInLink));
      const notFound: string[] = [];
      let added = 0;
      // One at a time: keeps the link's order and stays gentle on the geocoder.
      for (const entry of entries) {
        let place: Place | undefined = entry.lngLat ? { name: entry.name, label: entry.name, lngLat: entry.lngLat } : undefined;
        if (!place) place = (await searchPlaces(entry.name, { lang: getLanguage() }).catch(() => []))[0];
        if (editorSession() !== session) return null;
        const state = useEditor.getState();
        if (!place) {
          notFound.push(entry.name);
          continue;
        }
        state.addPlace(place);
        added++;
      }
      if (added === 0) throw new LocalizedError(inBothLanguages(editorMessages, (messages) => messages.linkPlacesNotFound));
      setLink('');
      setLinkOpen(false);
      return inBothLanguages(editorMessages, (messages) => messages.linkStopsAdded(added, notFound));
    });
  };

  return (
    <section className="import-actions" aria-label={t.importTitle}>
      <h3 className="import-actions__title">{t.importTitle}</h3>
      <div className="import-actions__buttons">
        <Button size="sm" loading={busy === 'photos'} disabled={busy !== null} onClick={() => photoInput.current?.click()}>
          <Icon name="photo" size={16} />
          {t.routeFromPhotos}
        </Button>
        <Button size="sm" loading={busy === 'track'} disabled={busy !== null} onClick={() => trackInput.current?.click()}>
          <Icon name="file" size={16} />
          {t.trackFile}
        </Button>
        <Button size="sm" aria-expanded={linkOpen} disabled={busy !== null && busy !== 'link'} onClick={() => setLinkOpen((open) => !open)}>
          <Icon name="link" size={16} />
          {t.googleMapsLink}
        </Button>
      </div>
      <input ref={photoInput} type="file" accept="image/*" multiple hidden onChange={importPhotoFiles} />
      <input ref={trackInput} type="file" accept={TRACK_FILE_TYPES} hidden onChange={importTrackFile} />
      {linkOpen ? (
        <form className="import-actions__link" onSubmit={importLink}>
          <input
            className="ui-input"
            type="url"
            inputMode="url"
            aria-label={t.googleMapsLink}
            placeholder="https://www.google.com/maps/dir/…"
            autoFocus
            value={link}
            onChange={(event) => setLink(event.currentTarget.value)}
          />
          <Button size="sm" variant="primary" type="submit" loading={busy === 'link'} disabled={link.trim() === ''}>
            {t.add}
          </Button>
        </form>
      ) : null}
      {busy ? (
        <p className="import-actions__message" role="status">
          {busy === 'photos' ? t.readingPhotos : busy === 'track' ? t.readingFile : t.findingLinkPlaces}
        </p>
      ) : message ? (
        <p className="import-actions__message" data-failed={message.failed || undefined} role={message.failed ? 'alert' : 'status'}>
          {message.failed ? localizedMessage(message.error, message.fallback, language) : message.text[language]}
        </p>
      ) : null}
    </section>
  );
}
