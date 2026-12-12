// OWNER: panels agent. Export tab: output format, music, size estimate, capability check, and the export itself.
import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { uid } from '../../core/defaults';
import type { AudioRecord, FilmSettings } from '../../core/types';
import { intlLocale, useLanguage, useMessages, type Language } from '../../i18n';
import type { ExportEstimate } from '../../render/exporter';
import { getAudio } from '../../storage/db';
import { createFilmAudioKeeper, storeAudioWhileWanted } from '../../storage/filmAudio';
import { editorSession, routeSearchLabel, saveNow, useEditor } from '../store';
import { Button, Field, Icon, IconButton, Notice, Section, Segmented, Slider } from '../ui';
import { ExportDialog, type ExportJob } from './ExportDialog';
import { loadExporter, type ExporterModule } from './exporterLoader';
import { NoFilm } from './PanelEmpty';
import { setSettings, useSettings } from './editorState';
import { formatBytes, formatClock, sanitizeFileName } from './format';
import { exportMessages } from './messages';
import './panels.css';

const FORMAT_KEYS = ['aspect', 'resolution', 'fps'] as const;
const AUDIO_KEYS = ['audioId', 'audioVolume'] as const;

const ASPECT_OPTIONS: { value: FilmSettings['aspect']; label: string }[] = [
  { value: '16:9', label: '16:9' },
  { value: '9:16', label: '9:16' },
  { value: '1:1', label: '1:1' },
];
const RESOLUTION_OPTIONS: { value: FilmSettings['resolution']; label: string }[] = [
  { value: 720, label: '720p' },
  { value: 1080, label: '1080p' },
  { value: 1440, label: '1440p' },
  { value: 2160, label: '4K' },
];
const FPS_OPTIONS: { value: FilmSettings['fps']; label: string }[] = [
  { value: 30, label: '30' },
  { value: 60, label: '60' },
];

function FormatSection() {
  const copy = useMessages(exportMessages);
  const settings = useSettings(FORMAT_KEYS);
  if (!settings) return null;
  return (
    <Section title={copy.format}>
      <Field label={copy.aspect} layout="row">
        <Segmented label={copy.aspect} value={settings.aspect} options={ASPECT_OPTIONS} onChange={(aspect) => setSettings({ aspect })} />
      </Field>
      <Field label={copy.resolution} layout="row">
        <Segmented label={copy.resolution} value={settings.resolution} options={RESOLUTION_OPTIONS} onChange={(resolution) => setSettings({ resolution })} />
      </Field>
      <Field label={copy.fps} layout="row">
        <Segmented label={copy.fps} value={settings.fps} options={FPS_OPTIONS} onChange={(fps) => setSettings({ fps })} />
      </Field>
    </Section>
  );
}

// Reclaims tracks the open film stops using (removed, replaced, undone) for as long as the page lives. A track is
// only deleted once the film without it is confirmed stored.
const audioKeeper = createFilmAudioKeeper(saveNow);

function reportFilmAudio(): void {
  const film = useEditor.getState().film;
  audioKeeper.observe(film?.id ?? null, film?.settings.audioId ?? null);
}
reportFilmAudio();
useEditor.subscribe(reportFilmAudio);

/** Full decode: the only way to get a trustworthy duration for VBR MP3s, and it proves the browser can read the file. */
async function decodeAudioDuration(file: Blob): Promise<number> {
  const context = new AudioContext();
  try {
    const decoded = await context.decodeAudioData(await file.arrayBuffer());
    return decoded.duration;
  } finally {
    void context.close();
  }
}

type AudioFailure = 'musicSaveFailed' | 'musicUnreadable';

function AudioSection() {
  const copy = useMessages(exportMessages);
  const settings = useSettings(AUDIO_KEYS);
  const audioId = settings?.audioId ?? null;
  const [record, setRecord] = useState<Pick<AudioRecord, 'id' | 'name' | 'duration'> | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<AudioFailure | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const attachAttemptRef = useRef(0);

  useEffect(() => {
    if (audioId === null) return;
    let active = true;
    // An undo may have brought back a track that is still being written back to the store.
    audioKeeper
      .settled()
      .then(() => getAudio(audioId))
      .then(
        (stored) => {
          if (active && stored) setRecord({ id: stored.id, name: stored.name, duration: stored.duration });
        },
        (error: unknown) => console.warn('Could not read the stored audio track', error),
      );
    return () => {
      active = false;
    };
  }, [audioId]);

  if (!settings) return null;

  const attachFile = async (file: File) => {
    attachAttemptRef.current += 1;
    const attempt = attachAttemptRef.current;
    const session = editorSession();
    // Decoding takes a while: by its end another file may have been picked, or the film closed or swapped for another.
    const isStillWanted = () => attempt === attachAttemptRef.current && editorSession() === session;
    setBusy(true);
    setFailure(null);
    let nextFailure: AudioFailure | null = null;
    try {
      const duration = await decodeAudioDuration(file);
      const saved: AudioRecord = { id: uid(), blob: file, name: file.name, duration };
      try {
        if (await storeAudioWhileWanted(saved, isStillWanted)) {
          setRecord({ id: saved.id, name: saved.name, duration });
          setSettings({ audioId: saved.id });
        }
      } catch (error) {
        console.error('Saving the audio track failed', error);
        nextFailure = 'musicSaveFailed';
      }
    } catch {
      nextFailure = 'musicUnreadable';
    }
    if (attempt !== attachAttemptRef.current) return;
    setFailure(nextFailure);
    setBusy(false);
  };

  const shownRecord = record && record.id === audioId ? record : null;
  return (
    <Section title={copy.music}>
      <input
        ref={fileInputRef}
        hidden
        type="file"
        accept="audio/*"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file) void attachFile(file);
        }}
      />
      {audioId === null ? (
        <>
          <Button icon="upload" block loading={busy} onClick={() => fileInputRef.current?.click()}>
            {copy.addMusic}
          </Button>
          {failure ? null : <p className="panel-hint">{copy.musicHint}</p>}
        </>
      ) : (
        <>
          <div className="audio-track">
            <Icon name="music" size={16} />
            <span className="audio-track__name">{shownRecord ? shownRecord.name : copy.musicFile}</span>
            {shownRecord ? <span className="audio-track__duration">{formatClock(shownRecord.duration)}</span> : null}
            <IconButton icon="upload" label={copy.replaceMusic} size="sm" disabled={busy} onClick={() => fileInputRef.current?.click()} />
            <IconButton icon="trash" label={copy.removeMusic} size="sm" disabled={busy} onClick={() => setSettings({ audioId: null })} />
          </div>
          <Field label={copy.volume} layout="row">
            <Slider label={copy.musicVolume} value={Math.round(settings.audioVolume * 100)} min={0} max={100} step={1} format={(percent) => `${percent}%`} onChange={(percent) => setSettings({ audioVolume: percent / 100 })} />
          </Field>
        </>
      )}
      {failure ? <Notice tone="danger">{copy[failure]}</Notice> : null}
    </Section>
  );
}

type Capability = { state: 'checking' } | { state: 'ok' } | { state: 'unsupported'; reason: Record<Language, string> | null } | { state: 'unknown' };

const CHECKING: Capability = { state: 'checking' };
const PREVIEW_SECONDS = 5;

function OutputSection() {
  const language = useLanguage();
  const copy = exportMessages[language];
  const film = useEditor((state) => state.film);
  // Estimating walks the whole timeline; it may trail the controls by a frame instead of blocking them.
  const deferredFilm = useDeferredValue(film);
  const [exporter, setExporter] = useState<ExporterModule | null>(null);
  const [capability, setCapability] = useState<Capability>(CHECKING);
  const [job, setJob] = useState<ExportJob | null>(null);

  useEffect(() => {
    let active = true;
    loadExporter().then(
      (loaded) => {
        if (active) setExporter(loaded);
      },
      (error: unknown) => {
        console.error('Exporter failed to load', error);
        if (active) setCapability({ state: 'unknown' });
      },
    );
    return () => {
      active = false;
    };
  }, []);

  const estimate = useMemo((): ExportEstimate | null => {
    if (!exporter || !deferredFilm || deferredFilm.stops.length === 0) return null;
    try {
      return exporter.estimateExport(deferredFilm);
    } catch {
      return null;
    }
  }, [exporter, deferredFilm]);

  const aspect = film?.settings.aspect;
  const resolution = film?.settings.resolution;
  const fps = film?.settings.fps;
  useEffect(() => {
    const currentFilm = useEditor.getState().film;
    if (!exporter || !currentFilm) return;
    let active = true;
    setCapability(CHECKING);
    exporter.canExport(currentFilm).then(
      (result) => {
        if (active) setCapability(result.ok ? { state: 'ok' } : { state: 'unsupported', reason: result.reason ?? null });
      },
      (error: unknown) => {
        console.warn('Export capability check failed', error);
        if (active) setCapability({ state: 'unknown' });
      },
    );
    return () => {
      active = false;
    };
  }, [exporter, aspect, resolution, fps]);

  // The plan probes the browser (save dialog, device memory), so it is worked out once per estimate, not per render.
  const storage = useMemo(() => (exporter && estimate ? exporter.exportStorageMode(estimate) : null), [exporter, estimate]);

  if (!film) return null;

  const hasStops = film.stops.length > 0;
  const routeSearch = routeSearchLabel(film);
  const routesPending = routeSearch !== null;
  const blocked = !hasStops || routesPending || capability.state === 'unsupported' || capability.state === 'checking';
  const tooLarge = storage !== null && !storage.allowed;

  const startPreview = () => {
    const snapshot = useEditor.getState().film;
    if (snapshot) setJob({ film: snapshot, limitSeconds: PREVIEW_SECONDS });
  };

  const startExport = async () => {
    const snapshot = useEditor.getState().film;
    if (!snapshot || !exporter) return;
    let file: FileSystemFileHandle | undefined;
    try {
      // Decided on the film as it is at this click; the estimate on screen may still be catching up with an edit.
      const plan = exporter.exportStorageMode(exporter.estimateExport(snapshot));
      if (!plan.allowed) return;
      if (plan.mode === 'disk') {
        // Browsers open the save dialog only inside the click, so nothing asynchronous may come before it.
        const picked = await exporter.pickExportFile(`${sanitizeFileName(snapshot.name)}.mp4`);
        if (!picked) return;
        file = picked;
      }
    } catch (error) {
      // Without a file the exporter assembles in memory, and refuses up front if the film is too large for that.
      console.warn('Could not prepare a file to stream the export into', error);
    }
    setJob({ film: snapshot, file });
  };

  return (
    <Section title={copy.export}>
      <dl className="export-estimate">
        <div>
          <dt>{copy.length}</dt>
          <dd>{estimate ? formatClock(estimate.duration) : '—'}</dd>
        </div>
        <div>
          <dt>{copy.frames}</dt>
          <dd>{estimate ? `${estimate.frames.toLocaleString(intlLocale(language))} · ${estimate.fps}fps` : '—'}</dd>
        </div>
        <div>
          <dt>{copy.size}</dt>
          <dd>{estimate ? `${estimate.width}×${estimate.height}` : '—'}</dd>
        </div>
        <div>
          <dt>{copy.estimatedSize}</dt>
          <dd>{estimate ? copy.approximately(formatBytes(estimate.bytes)) : '—'}</dd>
        </div>
      </dl>
      {storage?.warning ? <Notice tone={storage.allowed ? 'warning' : 'danger'}>{storage.warning[language]}</Notice> : null}

      {!hasStops ? (
        <Notice tone="info">{copy.addStopsFirst}</Notice>
      ) : routesPending ? (
        <Notice tone="info">{copy.routesPending(routeSearch)}</Notice>
      ) : capability.state === 'unsupported' ? (
        <Notice tone="danger">{capability.reason?.[language] ?? copy.unsupported}</Notice>
      ) : capability.state === 'unknown' ? (
        <Notice tone="warning">{copy.capabilityUnknown}</Notice>
      ) : null}

      <div className="export-actions">
        <Button disabled={blocked} onClick={startPreview}>
          {copy.preview(PREVIEW_SECONDS)}
        </Button>
        <Button
          variant="primary"
          icon="download"
          disabled={blocked || tooLarge}
          loading={hasStops && !routesPending && capability.state === 'checking'}
          onClick={() => void startExport()}
        >
          {copy.exportMp4}
        </Button>
      </div>
      <p className="panel-hint">
        {storage?.mode === 'disk' ? copy.pickLocationFirst : null}
        {copy.keepTabVisible}
      </p>

      {job ? <ExportDialog job={job} onClose={() => setJob(null)} /> : null}
    </Section>
  );
}

export function ExportPanel() {
  const filmIsOpen = useEditor((state) => state.film !== null);
  if (!filmIsOpen) return <NoFilm />;
  return (
    <div className="panel">
      <FormatSection />
      <AudioSection />
      <OutputSection />
    </div>
  );
}
