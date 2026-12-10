// Runs one export (or a 5-second preview) inside a modal: live render host, progress, cancel, then the result video.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { canonicalViewport } from '../../core/defaults';
import type { Film } from '../../core/types';
import type { ExportProgress } from '../../render/exporter';
import { Button, Dialog, Notice, Progress } from '../ui';
import { loadExporter } from './exporterLoader';
import { formatBytes, formatRemaining, sanitizeFileName } from './format';

export interface ExportJob {
  /** Snapshot taken when the user pressed the button; later edits do not affect a running export. */
  film: Film;
  /** Set for the quick preview: render only the first N seconds. */
  limitSeconds?: number;
}

const PHASE_LABEL: Record<ExportProgress['phase'], string> = {
  preparing: '지도를 준비하는 중',
  rendering: '프레임을 그리는 중',
  encoding: '인코딩하는 중',
  finalizing: '파일을 마무리하는 중',
  done: '완료',
};

type RunState =
  | { status: 'running' }
  | { status: 'done'; url: string; bytes: number }
  | { status: 'error'; message: string };

const RUNNING: RunState = { status: 'running' };

/** Stable ref callback: moves keyboard focus to the main action when a finished run swaps the footer. */
function focusWhenMounted(element: HTMLElement | null): void {
  element?.focus({ preventScroll: true });
}

export function ExportDialog({ job, onClose }: { job: ExportJob; onClose: () => void }) {
  const { film, limitSeconds } = job;
  const isPreview = limitSeconds !== undefined;
  const viewport = canonicalViewport(film.settings.aspect);
  const [run, setRun] = useState<RunState>(RUNNING);
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [tabWasHidden, setTabWasHidden] = useState(false);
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
        return exporter.exportVideo({ film, host, onProgress, signal: controller.signal, limitSeconds });
      })
      .then(
        (video) => {
          if (controller.signal.aborted) return;
          resultUrl = URL.createObjectURL(video);
          setRun({ status: 'done', url: resultUrl, bytes: video.size });
        },
        (error: unknown) => {
          if (controller.signal.aborted) return;
          console.error('Export failed', error);
          const detail = error instanceof Error ? error.message : '';
          setRun({ status: 'error', message: detail || '알 수 없는 오류로 렌더링이 멈췄어요. 해상도를 낮춰 다시 시도해 보세요.' });
        },
      )
      .finally(stopWatching);

    return () => {
      controller.abort();
      stopWatching();
      if (resultUrl) URL.revokeObjectURL(resultUrl);
    };
  }, [film, limitSeconds, attempt]);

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

  const retry = () => {
    setRun(RUNNING);
    setProgress(null);
    setTabWasHidden(false);
    setAttempt(attempt + 1);
  };

  const stageBox = { aspectRatio: `${viewport.width} / ${viewport.height}`, maxWidth: `calc(52dvh * ${viewport.width / viewport.height})` };
  const fraction = progress && progress.phase !== 'preparing' && progress.totalFrames > 0 ? progress.frame / progress.totalFrames : null;
  const fileName = `${sanitizeFileName(film.name)}${isPreview ? '-미리보기' : ''}.mp4`;

  let title = isPreview ? '미리보기 만드는 중' : 'MP4 내보내는 중';
  if (run.status === 'done') title = isPreview ? `처음 ${limitSeconds}초 미리보기` : '내보내기 완료';
  else if (run.status === 'error') title = '내보내지 못했어요';

  return (
    <Dialog
      open
      size="lg"
      title={title}
      dismissible={run.status !== 'running'}
      onClose={onClose}
      footer={
        run.status === 'running' ? (
          <Button onClick={onClose}>취소</Button>
        ) : run.status === 'done' ? (
          <>
            <Button onClick={onClose}>닫기</Button>
            <a ref={focusWhenMounted} className="ui-btn ui-btn--primary ui-btn--md" href={run.url} download={fileName}>
              <span className="ui-btn__content">{isPreview ? '미리보기 저장' : 'MP4 저장'}</span>
            </a>
          </>
        ) : (
          <>
            <Button onClick={onClose}>닫기</Button>
            <Button ref={focusWhenMounted} variant="primary" onClick={retry}>
              다시 시도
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
              <span>{PHASE_LABEL[progress?.phase ?? 'preparing']}</span>
              <span className="export-run__numbers">
                {progress && progress.totalFrames > 0 ? `${progress.frame.toLocaleString('ko-KR')} / ${progress.totalFrames.toLocaleString('ko-KR')} 프레임` : null}
                {progress && progress.eta !== null ? ` · ${formatRemaining(progress.eta)}` : null}
              </span>
            </div>
            <Progress label="내보내기 진행률" value={fraction} />
          </div>
          <Notice tone="warning">
            {tabWasHidden
              ? '탭이 가려진 동안에는 렌더링이 멈춰요. 끝날 때까지 이 탭을 화면에 띄워 두세요.'
              : '끝날 때까지 이 탭을 화면에 띄워 두세요. 다른 탭으로 가거나 창을 내리면 렌더링이 멈춰요.'}
          </Notice>
        </div>
      ) : run.status === 'done' ? (
        <div className="export-run">
          <video className="export-result" style={stageBox} src={run.url} controls playsInline />
          <p className="export-run__meta">
            {fileName} · {formatBytes(run.bytes)}
          </p>
        </div>
      ) : (
        <Notice tone="danger">{run.message}</Notice>
      )}
    </Dialog>
  );
}
