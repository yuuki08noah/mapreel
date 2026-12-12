// Frame-exact offline render: steps the scene one frame at a time, composites map + overlay, encodes to MP4.
// Loaded lazily by exporter.ts so the editor does not pay for mediabunny until an export starts.
import { AudioBufferSource, BufferTarget, CanvasSource, Mp4OutputFormat, Output, Quality, StreamTarget } from 'mediabunny';
import { CANONICAL_SHORT_SIDE, RESOLUTION_SIZE, canonicalViewport } from '../core/defaults';
import { buildTimeline, frameAt, type Segment } from '../core/timeline';
import type { Film } from '../core/types';
import { LocalizedError } from '../i18n';
import { getAudio, getPhoto, photoBitmap } from '../storage/db';
import { renderSoundtrack } from './audio';
import { photoDateRange, type DateRange } from './dateRange';
import { pickAudioCodec, pickVideoEncoding } from './encoding';
import { AUDIO_BITRATE, KEY_FRAME_INTERVAL_SECONDS, videoBitrate } from './exportPlan';
import { inMemoryPlanFor } from './exportStorage';
import type { ExportOptions, ExportProgress, ExportWarning } from './exporter';
import { loadOverlayFonts } from './fonts';
import { drawOverlay, drawTiltShift, photoCardImageSize, type OverlayContext } from './overlay';
import { destroyWhenStarted, startScene, type RenderScene, type SceneFactory } from './sceneStartup';
import { prepareSoundtrack } from './soundtrack';
import { StopPhotos, type PhotoDecoder } from './stopPhotos';

export type { RenderScene, SceneFactory } from './sceneStartup';

const UNSUPPORTED_ENCODER_MESSAGE = {
  en: 'This browser can’t make a video at this resolution. Lower the resolution, or try again in the latest Chrome or Edge.',
  ko: '이 브라우저에서는 이 해상도로 영상을 만들 수 없습니다. 해상도를 낮추거나 최신 Chrome·Edge에서 다시 시도해 주세요.',
};
const TOO_LARGE_MESSAGE = {
  en: 'This video is too large for this browser. Lower the resolution or frame rate.',
  ko: '영상이 너무 커서 이 브라우저에서는 만들 수 없어요. 해상도나 프레임 수를 낮춰 주세요.',
};
const NOTHING_TO_EXPORT_MESSAGE = {
  en: 'Nothing to export yet. Add a place first.',
  ko: '내보낼 장면이 없습니다. 장소를 먼저 추가해 주세요.',
};
const LOGO_MISSING: ExportWarning = {
  code: 'logo-missing',
  message: {
    en: 'Couldn’t find the logo image. If you continue, the video will have no logo.',
    ko: '로고 이미지를 찾을 수 없어요. 이대로 두면 로고 없는 영상이 만들어져요.',
  },
};

const PROGRESS_INTERVAL_MS = 250;
const ETA_WINDOW_FRAMES = 120;
/** The first frames pay for encoder start-up and shader compilation; an ETA drawn from them alone is wildly off. */
const ETA_MINIMUM_FRAMES = 8;
/** Longest the loop runs without handing control back, so clicks (cancel) and progress paints are never starved. */
const YIELD_INTERVAL_MS = 30;
/** Streamed files reserve room for their index up front; the packet counts get this much slack over the expected number. */
const PACKET_COUNT_SLACK = 1.34;
/** Shortest audio packet any MP4 audio encoder here produces, for sizing that reserve. */
const SHORTEST_AUDIO_PACKET_SECONDS = 0.01;

function abortError(): DOMException {
  return new DOMException('Export cancelled.', 'AbortError');
}

/** Settles with `promise`, or rejects as soon as the signal aborts, so waits on tiles or the encoder cancel promptly. */
function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError());
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

function nextMacrotask(): Promise<void> {
  if (typeof scheduler !== 'undefined' && typeof scheduler.yield === 'function') return scheduler.yield();
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * Thumbnails are sharp enough for small outputs; when the photo card is drawn larger than the thumbnail,
 * the original is decoded at exactly the drawn size.
 */
function exportPhotoDecoder(cardSize: { width: number; height: number }): PhotoDecoder {
  return {
    thumbnail: photoBitmap,
    async sharp(id, thumbnail) {
      const fit = Math.min(cardSize.width / thumbnail.width, cardSize.height / thumbnail.height);
      if (fit <= 1) return null;
      const record = await getPhoto(id);
      if (!record) return null;
      // Never enlarge past the original: beyond that the canvas scales just as well at draw time.
      const enlargement = Math.min(fit, Math.max(record.width, record.height) / Math.max(thumbnail.width, thumbnail.height));
      if (enlargement <= 1) return null;
      return createImageBitmap(record.blob, {
        resizeWidth: Math.round(thumbnail.width * enlargement),
        resizeHeight: Math.round(thumbnail.height * enlargement),
        resizeQuality: 'high',
      });
    },
  };
}

/** The postcard card prints when the trip happened; only that design pays for reading every photo record. */
async function filmDateRange(film: Film): Promise<DateRange | null> {
  const { settings } = film;
  if (settings.cardDesign !== 'postcard' || !(settings.intro || settings.outro)) return null;
  const takenAt = new Map<string, number>();
  for (const stop of film.stops) {
    for (const photoId of stop.photoIds) {
      const record = await getPhoto(photoId).catch(() => undefined);
      if (record?.takenAt !== undefined) takenAt.set(photoId, record.takenAt);
    }
  }
  return photoDateRange(film.stops, (photoId) => takenAt.get(photoId));
}

export async function renderFilm(options: ExportOptions, createScene: SceneFactory): Promise<Blob> {
  const { film, signal, onProgress } = options;
  const { settings } = film;
  const warn = options.onWarning ?? ((warning: ExportWarning) => console.warn(warning.message.en));
  const viewport = canonicalViewport(settings.aspect);
  const { width, height } = RESOLUTION_SIZE(settings.resolution, settings.aspect);
  const fps = settings.fps;
  const timeline = buildTimeline(film, viewport);
  const duration = options.limitSeconds === undefined ? timeline.duration : Math.min(timeline.duration, Math.max(0, options.limitSeconds));
  const totalFrames = Math.round(duration * fps);
  if (totalFrames < 1) throw new LocalizedError(NOTHING_TO_EXPORT_MESSAGE);
  if (signal.aborted) throw abortError();
  if (!options.file) {
    // Refused before any work: an in-memory export this large would fail only after every frame had been rendered.
    const wantsMusic = settings.audioId !== null && settings.audioVolume > 0;
    const estimatedBytes = ((videoBitrate(width, height, fps) + (wantsMusic ? AUDIO_BITRATE : 0)) * duration) / 8;
    const inMemory = inMemoryPlanFor(estimatedBytes);
    if (!inMemory.allowed) throw new LocalizedError(inMemory.warning ?? TOO_LARGE_MESSAGE);
  }

  const report = (phase: ExportProgress['phase'], frame: number, eta: number | null) => onProgress({ phase, frame, totalFrames, eta });
  report('preparing', 0, null);

  const container = document.createElement('div');
  container.style.cssText = `position:relative;width:${viewport.width}px;height:${viewport.height}px;overflow:hidden;pointer-events:none;`;
  const mapMount = document.createElement('div');
  mapMount.style.cssText = 'position:absolute;inset:0;';
  // The composited frame sits on top of the live map, so the host shows exactly what is being encoded.
  const outputCanvas = document.createElement('canvas');
  outputCanvas.width = width;
  outputCanvas.height = height;
  outputCanvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;';
  container.append(mapMount, outputCanvas);
  options.host.appendChild(container);

  const overlayScale = width / viewport.width;
  const stopPhotos = new StopPhotos(exportPhotoDecoder(photoCardImageSize(width, height, overlayScale)));
  let scenePromise: Promise<RenderScene> | null = null;
  let scene: RenderScene | null = null;
  let output: Output<Mp4OutputFormat, BufferTarget | StreamTarget> | null = null;
  let writable: FileSystemWritableFileStream | null = null;
  try {
    const context = outputCanvas.getContext('2d', { alpha: false });
    if (!context) throw new Error('2D canvas context unavailable');
    const encoding = await abortable(pickVideoEncoding(width, height, fps), signal);
    if (!encoding) throw new LocalizedError(UNSUPPORTED_ENCODER_MESSAGE);

    scenePromise = startScene(createScene, {
      container: mapMount,
      settings,
      interactive: false,
      pixelRatio: Math.min(width, height) / CANONICAL_SHORT_SIDE,
      preserveDrawingBuffer: true,
      photos: photoBitmap,
    }, signal);
    const logoId = settings.logoId;
    const [createdScene, soundtrack, dateRange, logo] = await abortable(Promise.all([
      scenePromise,
      prepareSoundtrack(settings, duration, { record: getAudio, codec: pickAudioCodec, render: renderSoundtrack }, warn),
      filmDateRange(film),
      logoId === null ? null : photoBitmap(logoId),
      loadOverlayFonts(film),
    ]), signal);
    // The scene was created with these settings, so only the film data is still missing.
    scene = createdScene;
    scene.setFilm(film);
    if (logoId !== null) {
      if (logo) stopPhotos.pin(logoId, logo);
      else warn(LOGO_MISSING);
    }

    if (options.file) writable = await abortable(options.file.createWritable(), signal);
    output = new Output({
      // A streamed file cannot be rewritten once it is on disk, so room for its index is reserved at the start instead.
      format: new Mp4OutputFormat({ fastStart: writable ? 'reserve' : 'in-memory' }),
      target: writable ? new StreamTarget(writable, { chunked: true }) : new BufferTarget(),
    });
    const videoSource = new CanvasSource(outputCanvas, {
      codec: encoding.codec,
      fullCodecString: encoding.fullCodecString,
      quality: new Quality({ bitrate: encoding.bitrate }),
      keyFrameInterval: KEY_FRAME_INTERVAL_SECONDS,
      latencyMode: 'quality',
    });
    output.addVideoTrack(videoSource, { frameRate: fps, maximumPacketCount: Math.ceil(totalFrames * PACKET_COUNT_SLACK) + 16 });
    const audioSource = soundtrack ? new AudioBufferSource({ codec: soundtrack.codec, quality: new Quality({ bitrate: AUDIO_BITRATE }) }) : null;
    if (audioSource) output.addAudioTrack(audioSource, { maximumPacketCount: Math.ceil((duration / SHORTEST_AUDIO_PACKET_SECONDS) * PACKET_COUNT_SLACK) + 16 });
    await abortable(output.start(), signal);

    const overlay: OverlayContext = {
      film, timeline, width, height, dateRange,
      frame: frameAt(film, timeline, viewport, 0),
      scale: overlayScale,
      photos: stopPhotos.bitmaps,
    };
    const frameSeconds = 1 / fps;
    const frameFinishedAt = new Float64Array(ETA_WINDOW_FRAMES);
    let shownStop: number | null = null;
    /** The hold of the stop on screen: its length decides how many photos get a turn, its start which one is up. */
    let hold: Segment | undefined;
    let lastProgressAt = 0;
    let lastYieldAt = performance.now();
    for (let index = 0; index < totalFrames; index++) {
      const time = index * frameSeconds;
      const frame = index === 0 ? overlay.frame : frameAt(film, timeline, viewport, time);
      overlay.frame = frame;
      if (frame.activeStop !== shownStop) {
        shownStop = frame.activeStop;
        const stopIndex = shownStop;
        hold = stopIndex === null ? undefined : timeline.segments.find((segment) => segment.kind === 'hold' && segment.stopIndex === stopIndex);
        await abortable(stopPhotos.show(hold && stopIndex !== null ? film.stops[stopIndex] : undefined, hold ? hold.end - hold.start : 0), signal);
      }
      if (hold) {
        const sharpening = stopPhotos.focus(time - hold.start);
        if (sharpening) await abortable(sharpening, signal);
      }
      scene.applyFrame(frame);
      await abortable(scene.renderedIdle(), signal);

      const sceneCanvas = scene.getCanvas();
      if (settings.tiltShift) {
        drawTiltShift(context, sceneCanvas, width, height);
      } else {
        // 'copy' also carries transparent map pixels (space around the globe) instead of leaving the previous frame there.
        context.globalCompositeOperation = 'copy';
        context.drawImage(sceneCanvas, 0, 0, width, height);
        context.globalCompositeOperation = 'source-over';
      }
      drawOverlay(context, overlay);
      await abortable(videoSource.add(time, frameSeconds), signal);

      const now = performance.now();
      frameFinishedAt[index % ETA_WINDOW_FRAMES] = now;
      if (now - lastProgressAt >= PROGRESS_INTERVAL_MS || index === totalFrames - 1) {
        lastProgressAt = now;
        const windowFrames = Math.min(index, ETA_WINDOW_FRAMES - 1);
        const millisecondsPerFrame = windowFrames >= ETA_MINIMUM_FRAMES ? (now - frameFinishedAt[(index - windowFrames) % ETA_WINDOW_FRAMES]) / windowFrames : null;
        report('rendering', index + 1, millisecondsPerFrame === null ? null : (millisecondsPerFrame * (totalFrames - index - 1)) / 1000);
      }
      if (now - lastYieldAt >= YIELD_INTERVAL_MS) {
        await nextMacrotask();
        if (signal.aborted) throw abortError();
        lastYieldAt = performance.now();
      }
    }

    report('encoding', totalFrames, null);
    videoSource.close();
    if (audioSource && soundtrack) {
      await abortable(audioSource.add(soundtrack.buffer), signal);
      audioSource.close();
    }
    report('finalizing', totalFrames, null);
    await abortable(output.finalize(), signal);
    let result: Blob;
    if (options.file) {
      result = await options.file.getFile();
    } else {
      const buffer = output.target instanceof BufferTarget ? output.target.buffer : null;
      if (!buffer) throw new Error('MP4 output is empty');
      result = new Blob([buffer], { type: 'video/mp4' });
    }
    report('done', totalFrames, 0);
    return result;
  } catch (error) {
    if (output && output.state !== 'finalized') await output.cancel();
    if (options.file) {
      // Cancelling leaves the stream closed by the muxer or still open here; either way no half-written file stays behind.
      await writable?.abort().catch(() => undefined);
      if ('remove' in options.file && typeof options.file.remove === 'function') await Promise.resolve(options.file.remove()).catch(() => undefined);
    }
    throw error;
  } finally {
    stopPhotos.clear();
    if (scene) scene.destroy();
    else if (scenePromise) destroyWhenStarted(scenePromise);
    container.remove();
  }
}
