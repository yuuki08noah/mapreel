import { useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { searchPlaces, type Place } from '../../services/geocode';
import { importPhotos, importTrack, parseGoogleMapsUrl } from '../../services/importers';
import { editorSession, useEditor } from '../store';
import { Button, Icon } from '../ui';
import { userMessage } from './labels';

type ImportKind = 'photos' | 'track' | 'link';

interface ImportMessage {
  text: string;
  failed: boolean;
}

const TRACK_FILE_TYPES = '.gpx,.kml,.geojson,.json,.tcx,application/gpx+xml,application/vnd.google-earth.kml+xml,application/geo+json';

export function ImportActions() {
  const [busy, setBusy] = useState<ImportKind | null>(null);
  const [message, setMessage] = useState<ImportMessage | null>(null);
  const [linkOpen, setLinkOpen] = useState(false);
  const [link, setLink] = useState('');
  const photoInput = useRef<HTMLInputElement>(null);
  const trackInput = useRef<HTMLInputElement>(null);

  /** Runs one import; `task` resolves to the summary shown afterwards, or to '' when the film it started in is gone. */
  const run = async (kind: ImportKind, fallbackError: string, task: (session: number) => Promise<string>) => {
    // Taken before any reading starts: by the time a file is parsed and its places are named, another film may be open.
    const session = editorSession();
    setBusy(kind);
    setMessage(null);
    try {
      const text = await task(session);
      if (text) setMessage({ text, failed: false });
    } catch (error) {
      console.error('Import failed', error);
      setMessage({ text: userMessage(error, fallbackError), failed: true });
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
    void run('photos', '사진을 읽지 못했어요', async (session) => {
      const { stops, photos, unplaced } = await importPhotos(files);
      if (stops.length === 0) throw new Error('위치 정보가 있는 사진이 없어서 경로를 만들지 못했어요');
      if (!(await useEditor.getState().addImported(stops, undefined, photos, session))) return '';
      const added = `사진 ${photos.length}장으로 장소 ${stops.length}곳을 추가했어요.`;
      return unplaced.length > 0 ? `${added} 위치 정보가 없는 ${unplaced.length}장은 빠졌어요.` : added;
    });
  };

  const importTrackFile = (event: ChangeEvent<HTMLInputElement>) => {
    const [file] = takeFiles(event);
    if (!file) return;
    void run('track', '파일을 읽지 못했어요', async (session) => {
      const { stops, legGeometries } = await importTrack(file);
      if (stops.length === 0) throw new Error('파일에서 경로를 찾지 못했어요');
      if (!(await useEditor.getState().addImported(stops, legGeometries, undefined, session))) return '';
      return `장소 ${stops.length}곳을 추가했어요.`;
    });
  };

  const importLink = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const url = link.trim();
    if (!url || busy) return;
    void run('link', '링크를 읽지 못했어요', async (session) => {
      const entries = await parseGoogleMapsUrl(url);
      if (entries.length === 0) throw new Error('링크에서 장소를 찾지 못했어요');
      const notFound: string[] = [];
      let added = 0;
      // One at a time: keeps the link's order and stays gentle on the geocoder.
      for (const entry of entries) {
        let place: Place | undefined = entry.lngLat ? { name: entry.name, label: entry.name, lngLat: entry.lngLat } : undefined;
        if (!place) place = (await searchPlaces(entry.name, { lang: 'ko' }).catch(() => []))[0];
        if (editorSession() !== session) return '';
        const state = useEditor.getState();
        if (!place) {
          notFound.push(entry.name);
          continue;
        }
        state.addPlace(place);
        added++;
      }
      if (added === 0) throw new Error('링크에 있는 장소를 지도에서 찾지 못했어요');
      setLink('');
      setLinkOpen(false);
      const summary = `장소 ${added}곳을 추가했어요.`;
      return notFound.length > 0 ? `${summary} 찾지 못한 곳: ${notFound.join(', ')}` : summary;
    });
  };

  return (
    <section className="import-actions" aria-label="가져오기">
      <h3 className="import-actions__title">가져오기</h3>
      <div className="import-actions__buttons">
        <Button size="sm" loading={busy === 'photos'} disabled={busy !== null} onClick={() => photoInput.current?.click()}>
          <Icon name="photo" size={16} />
          사진에서 경로 만들기
        </Button>
        <Button size="sm" loading={busy === 'track'} disabled={busy !== null} onClick={() => trackInput.current?.click()}>
          <Icon name="file" size={16} />
          GPX/KML/GeoJSON 파일
        </Button>
        <Button size="sm" aria-expanded={linkOpen} disabled={busy !== null && busy !== 'link'} onClick={() => setLinkOpen((open) => !open)}>
          <Icon name="link" size={16} />
          Google 지도 링크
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
            aria-label="Google 지도 링크"
            placeholder="https://www.google.com/maps/dir/…"
            autoFocus
            value={link}
            onChange={(event) => setLink(event.currentTarget.value)}
          />
          <Button size="sm" variant="primary" type="submit" loading={busy === 'link'} disabled={link.trim() === ''}>
            추가
          </Button>
        </form>
      ) : null}
      {busy ? (
        <p className="import-actions__message" role="status">
          {busy === 'photos' ? '사진의 위치 정보를 읽는 중이에요' : busy === 'track' ? '파일을 읽는 중이에요' : '링크의 장소를 찾는 중이에요'}
        </p>
      ) : message ? (
        <p className="import-actions__message" data-failed={message.failed || undefined} role={message.failed ? 'alert' : 'status'}>
          {message.text}
        </p>
      ) : null}
    </section>
  );
}
