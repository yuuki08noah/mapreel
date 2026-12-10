// OWNER: panels agent. 내보내기 tab: output format, music, size estimate, capability check, and the export itself.
import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { uid } from '../../core/defaults';
import type { AudioRecord, FilmSettings } from '../../core/types';
import type { ExportEstimate } from '../../render/exporter';
import { getAudio, saveAudio } from '../../storage/db';
import { useEditor } from '../store';
import { Button, Field, Icon, IconButton, Notice, Section, Segmented, Slider } from '../ui';
import { ExportDialog, type ExportJob } from './ExportDialog';
import { loadExporter, type ExporterModule } from './exporterLoader';
import { NoFilm } from './PanelEmpty';
import { setSettings, useSettings } from './editorState';
import { formatBytes, formatClock } from './format';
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
  const settings = useSettings(FORMAT_KEYS);
  if (!settings) return null;
  return (
    <Section title="형식">
      <Field label="화면 비율" layout="row">
        <Segmented label="화면 비율" value={settings.aspect} options={ASPECT_OPTIONS} onChange={(aspect) => setSettings({ aspect })} />
      </Field>
      <Field label="해상도" layout="row">
        <Segmented label="해상도" value={settings.resolution} options={RESOLUTION_OPTIONS} onChange={(resolution) => setSettings({ resolution })} />
      </Field>
      <Field label="초당 프레임" layout="row">
        <Segmented label="초당 프레임" value={settings.fps} options={FPS_OPTIONS} onChange={(fps) => setSettings({ fps })} />
      </Field>
    </Section>
  );
}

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

function AudioSection() {
  const settings = useSettings(AUDIO_KEYS);
  const audioId = settings?.audioId ?? null;
  const [record, setRecord] = useState<Pick<AudioRecord, 'id' | 'name' | 'duration'> | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const attachAttemptRef = useRef(0);

  useEffect(() => {
    if (audioId === null) return;
    let active = true;
    getAudio(audioId).then(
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
    // Decoding takes a while; if another file is picked meanwhile, only the newest attempt may report back.
    attachAttemptRef.current += 1;
    const attempt = attachAttemptRef.current;
    setBusy(true);
    setErrorMessage(null);
    let failure: string | null = null;
    try {
      const duration = await decodeAudioDuration(file);
      if (attempt !== attachAttemptRef.current) return;
      const saved: AudioRecord = { id: uid(), blob: file, name: file.name, duration };
      try {
        await saveAudio(saved);
        if (attempt !== attachAttemptRef.current) return;
        setRecord({ id: saved.id, name: saved.name, duration });
        setSettings({ audioId: saved.id });
      } catch (error) {
        console.error('Saving the audio track failed', error);
        failure = '음악을 저장하지 못했어요. 브라우저 저장 공간을 확인한 뒤 다시 시도해 주세요.';
      }
    } catch {
      failure = '오디오로 읽을 수 없는 파일이에요. MP3, M4A, WAV 파일을 골라 주세요.';
    }
    if (attempt !== attachAttemptRef.current) return;
    setErrorMessage(failure);
    setBusy(false);
  };

  const shownRecord = record && record.id === audioId ? record : null;
  return (
    <Section title="음악">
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
            음악 파일 추가
          </Button>
          {errorMessage ? null : <p className="panel-hint">영상에 배경 음악으로 들어가요. MP3, M4A, WAV.</p>}
        </>
      ) : (
        <>
          <div className="audio-track">
            <Icon name="music" size={16} />
            <span className="audio-track__name">{shownRecord ? shownRecord.name : '음악 파일'}</span>
            {shownRecord ? <span className="audio-track__duration">{formatClock(shownRecord.duration)}</span> : null}
            <IconButton icon="upload" label="다른 파일로 바꾸기" size="sm" disabled={busy} onClick={() => fileInputRef.current?.click()} />
            <IconButton icon="trash" label="음악 빼기" size="sm" disabled={busy} onClick={() => setSettings({ audioId: null })} />
          </div>
          <Field label="음량" layout="row">
            <Slider label="음악 음량" value={Math.round(settings.audioVolume * 100)} min={0} max={100} step={1} format={(percent) => `${percent}%`} onChange={(percent) => setSettings({ audioVolume: percent / 100 })} />
          </Field>
        </>
      )}
      {errorMessage ? <Notice tone="danger">{errorMessage}</Notice> : null}
    </Section>
  );
}

type Capability = { state: 'checking' } | { state: 'ok' } | { state: 'unsupported'; reason: string } | { state: 'unknown' };

const CHECKING: Capability = { state: 'checking' };
const UNSUPPORTED_FALLBACK = '이 브라우저는 MP4 인코딩(WebCodecs H.264)을 지원하지 않아요. 최신 Chrome이나 Edge에서 열어 주세요.';

function OutputSection() {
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
        if (active) setCapability(result.ok ? { state: 'ok' } : { state: 'unsupported', reason: result.reason || UNSUPPORTED_FALLBACK });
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

  if (!film) return null;

  const hasStops = film.stops.length > 0;
  const routesPending = film.legs.some((leg) => leg.status === 'pending');
  const blocked = !hasStops || routesPending || capability.state === 'unsupported' || capability.state === 'checking';
  const startExport = (limitSeconds?: number) => {
    const snapshot = useEditor.getState().film;
    if (snapshot) setJob({ film: snapshot, limitSeconds });
  };

  return (
    <Section title="내보내기">
      <dl className="export-estimate">
        <div>
          <dt>길이</dt>
          <dd>{estimate ? formatClock(estimate.duration) : '—'}</dd>
        </div>
        <div>
          <dt>프레임</dt>
          <dd>{estimate ? `${estimate.frames.toLocaleString('ko-KR')} · ${estimate.fps}fps` : '—'}</dd>
        </div>
        <div>
          <dt>크기</dt>
          <dd>{estimate ? `${estimate.width}×${estimate.height}` : '—'}</dd>
        </div>
        <div>
          <dt>예상 용량</dt>
          <dd>{estimate ? `약 ${formatBytes(estimate.bytes)}` : '—'}</dd>
        </div>
      </dl>

      {!hasStops ? (
        <Notice tone="info">경로에 지점을 추가하면 내보낼 수 있어요.</Notice>
      ) : routesPending ? (
        <Notice tone="info">경로를 불러오는 구간이 있어요. 끝나면 내보낼 수 있어요.</Notice>
      ) : capability.state === 'unsupported' ? (
        <Notice tone="danger">{capability.reason}</Notice>
      ) : capability.state === 'unknown' ? (
        <Notice tone="warning">이 브라우저에서 내보낼 수 있는지 확인하지 못했어요. 시도는 해 볼 수 있어요.</Notice>
      ) : null}

      <div className="export-actions">
        <Button disabled={blocked} onClick={() => startExport(5)}>
          5초 미리보기
        </Button>
        <Button variant="primary" icon="download" disabled={blocked} loading={hasStops && !routesPending && capability.state === 'checking'} onClick={() => startExport()}>
          MP4 내보내기
        </Button>
      </div>
      <p className="panel-hint">내보내는 동안에는 이 탭을 화면에 띄워 두어야 해요.</p>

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
