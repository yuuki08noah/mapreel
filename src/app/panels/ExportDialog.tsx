// Runs one export (or a 5-second preview) inside a modal: live render host, progress, cancel, then the result video.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { canonicalViewport } from '../../core/defaults';
import type { Film } from '../../core/types';
import { intlLocale, localizedMessage, useLanguage } from '../../i18n';
import type { ExportProgress, ExportWarning } from '../../render/exporter';
import { Button, Dialog, Notice, Progress } from '../ui';
import { loadExporter } from './exporterLoader';
import { formatBytes, formatRemaining, sanitizeFileName } from './format';
import { exportFailedFallback, exportMessages } from './messages';

export interface ExportJob {
  /** Snapshot taken when the user pressed the button; later edits do not affect a running export. */
  film: Film;
  /** Set for the quick preview: render only the first N seconds. */
  limitSeconds?: number;
  /** Where a large film is streamed to: the file the user picked in the export click. Never set for a preview. */
  file?: FileSystemFileHandle;
}

type RunState =
  | { status: 'running' }
  | { status: 'done'; url: string; file: File; shareable: boolean }
  | { status: 'error'; error: unknown };

const RUNNING: RunState = { status: 'running' };

/** Stable ref callback: moves keyboard focus to the main action when a finished run swaps the footer. */
function focusWhenMounted(element: HTMLElement | null): void {
  element?.focus({ preventScroll: true });
}

/** True where the system share sheet takes video files (phones, mostly). */
function canShareFile(file: File): boolean {
  try {
    return typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] });
  } catch {
    return false;
  }
}

export function ExportDialog({ job, onClose }: { job: ExportJob; onClose: () => void }) {
  const { film, limitSeconds } = job;
  const isPreview = limitSeconds !== undefined;
  const language = useLanguage();
  const copy = exportMessages[language];
  const viewport = canonicalViewport(film.settings.aspect);
  const [run, setRun] = useState<RunState>(RUNNING);
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [tabWasHidden, setTabWasHidden] = useState(false);
  const [shareFailed, setShareFailed] = useState(false);
  const [warnings, setWarnings] = useState<ExportWarning[]>([]);
  // A failed or cancelled run removes its half-written file, so a retry gets a newly picked one.
  const [target, setTarget] = useState(isPreview ? undefined : job.file);
  // Named once: a language switch must not restart the export, which depends on the name.
  const [fileName] = useState(() => `${sanitizeFileName(film.name)}${isPreview ? copy.previewFileSuffix : ''}.mp4`);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const controller = new AbortController();
    let resultUrl: string | null = null;
    let wakeLock: WakeLockSentinel | null = null;
    let latestProgress: ExportProgress | null = null;
    let progressFrame = 0;

    // The exporter may report every frame; the dialog repaints at most once per animation frame.
    const flushProgress = () => {
      progressFrame = 0;
      if (latestProgress) setProgress({ ...latestProgress });
    };
    const onProgress = (next: ExportProgress) => {
      latestProgress = next;
      if (progressFrame === 0) progressFrame = requestAnimationFrame(flushProgress);
    };
    const onWarning = (warning: ExportWarning) => {
      if (controller.signal.aborted) return;
      setWarnings((shown) => (shown.some((known) => known.code === warning.code) ? shown : [...shown, warning]));
    };

    const requestWakeLock = () => {
      if (!('wakeLock' in navigator) || document.visibilityState !== 'visible') return;
      navigator.wakeLock.request('screen').then(
        (sentinel) => {
          if (controller.signal.aborted) void sentinel.release();
          else wakeLock = sentinel;
        },
        () => undefined,
      );
    };
    const onVisibilityChange = () => {
      // The browser drops the wake lock whenever the tab is hidden; take it again on return.
      if (document.visibilityState === 'visible') requestWakeLock();
      else setTabWasHidden(true);
    };
    const stopWatching = () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      cancelAnimationFrame(progressFrame);
      void wakeLock?.release();
      wakeLock = null;
    };

    requestWakeLock();
    document.addEventListener('visibilitychange', onVisibilityChange);

    loadExporter()
      .then((exporter) => {
        controller.signal.throwIfAborted();
        return exporter.exportVideo({ film, host, onProgress, onWarning, signal: controller.signal, limitSeconds, file: target });
      })
      .then(
        (video) => {
          if (controller.signal.aborted) return;
          // Streamed to disk, the result already is the saved file and carries the name the user gave it.
          const file = video instanceof File ? video : new File([video], fileName, { type: video.type || 'video/mp4' });
          resultUrl = URL.createObjectURL(file);
          setRun({ status: 'done', url: resultUrl, file, shareable: canShareFile(file) });
        },
        (error: unknown) => {
          if (controller.signal.aborted) return;
          console.error('Export failed', error);
          setRun({ status: 'error', error });
        },
      )
      .finally(stopWatching);

    return () => {
      controller.abort();
      stopWatching();
      if (resultUrl) URL.revokeObjectURL(resultUrl);
    };
  }, [film, limitSeconds, fileName, target, attempt]);

  useLayoutEffect(() => {
    const stage = stageRef.current;
    const host = hostRef.current;
    if (!stage || !host || run.status !== 'running') return;
    // The host keeps the film's canonical CSS size so the export frames exactly like the preview; only its
    // on-screen box is scaled to fit the dialog.
    const fitHost = () => {
      host.style.transform = `scale(${stage.clientWidth / viewport.width})`;
    };
    fitHost();
    const observer = new ResizeObserver(fitHost);
    observer.observe(stage);
    return () => observer.disconnect();
  }, [run.status, viewport.width]);

  const retry = async () => {
    let nextTarget = target;
    if (target) {
      // The save dialog only opens inside a click; the exporter module is loaded by now, so this resolves at once.
      const exporter = await loadExporter();
      const picked = await exporter.pickExportFile(fileName);
      if (!picked) return;
      nextTarget = picked;
    }
    setTarget(nextTarget);
    setRun(RUNNING);
    setProgress(null);
    setTabWasHidden(false);
    setWarnings([]);
    setAttempt(attempt + 1);
  };

  const share = (file: File) => {
    setShareFailed(false);
    navigator.share({ files: [file], title: film.name }).catch((error: unknown) => {
      // Closing the share sheet without choosing anything is not a failure.
      if (error instanceof DOMException && error.name === 'AbortError') return;
      console.warn('Sharing the video failed', error);
      setShareFailed(true);
    });
  };

  const locale = intlLocale(language);
  const stageBox = { aspectRatio: `${viewport.width} / ${viewport.height}`, maxWidth: `calc(52dvh * ${viewport.width / viewport.height})` };
  const fraction = progress && progress.phase !== 'preparing' && progress.totalFrames > 0 ? progress.frame / progress.totalFrames : null;
  const warningNotices = warnings.map((warning) => (
    <Notice key={warning.code} tone="warning">
      {warning.message[language]}
    </Notice>
  ));

  let title = isPreview ? copy.makingPreview : copy.exportingMp4;
  if (run.status === 'done') title = isPreview ? copy.previewReady(limitSeconds) : copy.exportComplete;
  else if (run.status === 'error') title = copy.exportFailed;

  return (
    <Dialog
      open
      size="lg"
      title={title}
      dismissible={run.status !== 'running'}
      onClose={onClose}
      footer={
        run.status === 'running' ? (
          <Button onClick={onClose}>{copy.cancel}</Button>
        ) : run.status === 'done' ? (
          target ? (
            <>
              {run.shareable ? <Button onClick={() => share(run.file)}>{copy.share}</Button> : null}
              <Button ref={focusWhenMounted} variant="primary" onClick={onClose}>
                {copy.close}
              </Button>
            </>
          ) : (
            <>
              <Button onClick={onClose}>{copy.close}</Button>
              {run.shareable ? <Button onClick={() => share(run.file)}>{copy.share}</Button> : null}
              <a ref={focusWhenMounted} className="ui-btn ui-btn--primary ui-btn--md" href={run.url} download={run.file.name}>
                <span className="ui-btn__content">{isPreview ? copy.savePreview : copy.saveMp4}</span>
              </a>
            </>
          )
        ) : (
          <>
            <Button onClick={onClose}>{copy.close}</Button>
            <Button ref={focusWhenMounted} variant="primary" onClick={() => void retry()}>
              {copy.retry}
            </Button>
          </>
        )
      }
    >
      {run.status === 'running' ? (
        <div className="export-run" tabIndex={-1} data-autofocus>
          <div className="export-stage" ref={stageRef} style={stageBox}>
            <div className="export-stage__host" ref={hostRef} style={{ width: viewport.width, height: viewport.height }} />
          </div>
          <div className="export-run__status">
            <div className="export-run__line">
              <span>{copy.phases[progress?.phase ?? 'preparing']}</span>
              <span className="export-run__numbers">
                {progress && progress.totalFrames > 0 ? copy.frameProgress(progress.frame.toLocaleString(locale), progress.totalFrames.toLocaleString(locale)) : null}
                {progress && progress.eta !== null ? ` · ${formatRemaining(progress.eta, language)}` : null}
              </span>
            </div>
            <Progress label={copy.progressLabel} value={fraction} />
          </div>
          {warningNotices}
          <Notice tone="warning">{tabWasHidden ? copy.tabWasHidden : copy.keepTabOnScreen}</Notice>
        </div>
      ) : run.status === 'done' ? (
        <div className="export-run">
          <video className="export-result" style={stageBox} src={run.url} controls playsInline />
          <p className="export-run__meta">
            {run.file.name} · {formatBytes(run.file.size)}
          </p>
          {target ? <Notice tone="success">{copy.savedToPickedLocation}</Notice> : null}
          {warningNotices}
          {shareFailed ? (
            <Notice tone="warning">
              {copy.shareFailed} {target ? copy.sendSavedFile : copy.saveThenSend}
            </Notice>
          ) : null}
        </div>
      ) : (
        <Notice tone="danger">{localizedMessage(run.error, exportFailedFallback, language)}</Notice>
      )}
    </Dialog>
  );
}
