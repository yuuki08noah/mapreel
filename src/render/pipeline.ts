// Frame-exact offline render: steps the scene one frame at a time, composites map + overlay, encodes to MP4.
// Loaded lazily by exporter.ts so the editor does not pay for mediabunny until an export starts.
import { AudioBufferSource, BufferTarget, CanvasSource, Mp4OutputFormat, Output, Quality, type AudioCodec } from 'mediabunny';
import { CANONICAL_SHORT_SIDE, RESOLUTION_SIZE, canonicalViewport } from '../core/defaults';
import { buildTimeline, frameAt } from '../core/timeline';
import type { FilmSettings, Stop } from '../core/types';
import type { MapScene, SceneOptions } from '../map/scene';
import { getAudio, getPhoto, photoBitmap } from '../storage/db';
import { renderSoundtrack } from './audio';
import { pickAudioCodec, pickVideoEncoding } from './encoding';
import { AUDIO_BITRATE, KEY_FRAME_INTERVAL_SECONDS } from './exportPlan';
import type { ExportOptions, ExportProgress } from './exporter';
import { loadOverlayFonts } from './fonts';
import { drawOverlay, drawTiltShift, photoCardImageSize, type OverlayContext } from './overlay';

/** The part of MapScene the renderer drives; the only seam, so the pipeline can be exercised without MapLibre. */
export type RenderScene = Pick<MapScene, 'setFilm' | 'applyFrame' | 'renderedIdle' | 'getCanvas' | 'destroy'>;
export type SceneFactory = (options: SceneOptions) => Promise<RenderScene>;

const UNSUPPORTED_ENCODER_MESSAGE = '이 브라우저에서는 이 해상도로 영상을 만들 수 없습니다. 해상도를 낮추거나 최신 Chrome·Edge에서 다시 시도해 주세요.';

const PROGRESS_INTERVAL_MS = 250;
const ETA_WINDOW_FRAMES = 120;
/** The first frames pay for encoder start-up and shader compilation; an ETA drawn from them alone is wildly off. */
const ETA_MINIMUM_FRAMES = 8;
/** Longest the loop runs without handing control back, so clicks (cancel) and progress paints are never starved. */
const YIELD_INTERVAL_MS = 30;

function abortError(): DOMException {
  return new DOMException('내보내기를 취소했습니다.', 'AbortError');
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

async function loadSoundtrack(settings: FilmSettings, duration: number): Promise<{ buffer: AudioBuffer; codec: AudioCodec } | null> {
  if (!settings.audioId || settings.audioVolume <= 0) return null;
  try {
    const record = await getAudio(settings.audioId);
    if (!record) return null;
    const codec = await pickAudioCodec();
    if (!codec) {
      console.warn('No AAC or Opus encoder available; exporting without audio.');
      return null;
    }
    return { codec, buffer: await renderSoundtrack(record, duration, settings.audioVolume) };
  } catch (error) {
    console.warn('Soundtrack could not be decoded; exporting without audio.', error);
    return null;
  }
}

/**
 * Holds the photos of the stop currently on screen. Thumbnails are sharp enough for small outputs; when the card
 * is drawn larger than the thumbnail, the original is decoded at exactly the drawn size. Swapping per stop keeps
 * memory flat however many photos the film has.
 */
class StopPhotos {
  readonly bitmaps = new Map<string, ImageBitmap>();
  private readonly owned: ImageBitmap[] = [];

  constructor(private readonly cardSize: { width: number; height: number }) {}

  async show(stop: Stop | undefined): Promise<void> {
    this.clear();
    if (!stop) return;
    await Promise.all(stop.photoIds.map(async (id) => {
      try {
        const bitmap = await this.decode(id);
        if (bitmap) this.bitmaps.set(id, bitmap);
      } catch (error) {
        console.warn(`Photo ${id} could not be decoded; leaving it out of the export.`, error);
      }
    }));
  }

  clear(): void {
    this.bitmaps.clear();
    for (const bitmap of this.owned) bitmap.close();
    this.owned.length = 0;
  }

  private async decode(id: string): Promise<ImageBitmap | null> {
    const thumbnail = await photoBitmap(id);
    if (!thumbnail) return null;
    const fit = Math.min(this.cardSize.width / thumbnail.width, this.cardSize.height / thumbnail.height);
    if (fit <= 1) return thumbnail;
    const record = await getPhoto(id);
    if (!record) return thumbnail;
    // Never enlarge past the original: beyond that the canvas scales just as well at draw time.
    const enlargement = Math.min(fit, Math.max(record.width, record.height) / Math.max(thumbnail.width, thumbnail.height));
    if (enlargement <= 1) return thumbnail;
    const sharp = await createImageBitmap(record.blob, {
      resizeWidth: Math.round(thumbnail.width * enlargement),
      resizeHeight: Math.round(thumbnail.height * enlargement),
      resizeQuality: 'high',
    });
    this.owned.push(sharp);
    return sharp;
  }
}

export async function renderFilm(options: ExportOptions, createScene: SceneFactory): Promise<Blob> {
  const { film, signal, onProgress } = options;
  const { settings } = film;
  const viewport = canonicalViewport(settings.aspect);
  const { width, height } = RESOLUTION_SIZE(settings.resolution, settings.aspect);
  const fps = settings.fps;
  const timeline = buildTimeline(film, viewport);
  const duration = options.limitSeconds === undefined ? timeline.duration : Math.min(timeline.duration, Math.max(0, options.limitSeconds));
  const totalFrames = Math.round(duration * fps);
  if (totalFrames < 1) throw new Error('내보낼 장면이 없습니다. 장소를 먼저 추가해 주세요.');
  if (signal.aborted) throw abortError();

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
  const stopPhotos = new StopPhotos(photoCardImageSize(width, height, overlayScale));
  let scenePromise: Promise<RenderScene> | null = null;
  let scene: RenderScene | null = null;
  let output: Output<Mp4OutputFormat, BufferTarget> | null = null;
  try {
    const context = outputCanvas.getContext('2d', { alpha: false });
    if (!context) throw new Error('2D canvas context unavailable');
    const encoding = await abortable(pickVideoEncoding(width, height, fps), signal);
    if (!encoding) throw new Error(UNSUPPORTED_ENCODER_MESSAGE);

    scenePromise = createScene({
      container: mapMount,
      settings,
      interactive: false,
      pixelRatio: Math.min(width, height) / CANONICAL_SHORT_SIDE,
      preserveDrawingBuffer: true,
      photos: photoBitmap,
    });
    const [createdScene, soundtrack] = await abortable(Promise.all([scenePromise, loadSoundtrack(settings, duration), loadOverlayFonts(film)]), signal);
    // The scene was created with these settings, so only the film data is still missing.
    scene = createdScene;
    scene.setFilm(film);

    output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() });
    const videoSource = new CanvasSource(outputCanvas, {
      codec: encoding.codec,
      fullCodecString: encoding.fullCodecString,
      quality: new Quality({ bitrate: encoding.bitrate }),
      keyFrameInterval: KEY_FRAME_INTERVAL_SECONDS,
      latencyMode: 'quality',
    });
    output.addVideoTrack(videoSource, { frameRate: fps });
    const audioSource = soundtrack ? new AudioBufferSource({ codec: soundtrack.codec, quality: new Quality({ bitrate: AUDIO_BITRATE }) }) : null;
    if (audioSource) output.addAudioTrack(audioSource);
    await abortable(output.start(), signal);

    const overlay: OverlayContext = {
      film, timeline, width, height,
      frame: frameAt(film, timeline, viewport, 0),
      scale: overlayScale,
      photos: stopPhotos.bitmaps,
    };
    const frameSeconds = 1 / fps;
    const frameFinishedAt = new Float64Array(ETA_WINDOW_FRAMES);
    let shownStop: number | null = null;
    let lastProgressAt = 0;
    let lastYieldAt = performance.now();
    for (let index = 0; index < totalFrames; index++) {
      const time = index * frameSeconds;
      const frame = index === 0 ? overlay.frame : frameAt(film, timeline, viewport, time);
      overlay.frame = frame;
      if (frame.activeStop !== shownStop) {
        shownStop = frame.activeStop;
        await abortable(stopPhotos.show(shownStop === null ? undefined : film.stops[shownStop]), signal);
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
    const buffer = output.target.buffer;
    if (!buffer) throw new Error('MP4 output is empty');
    report('done', totalFrames, 0);
    return new Blob([buffer], { type: 'video/mp4' });
  } catch (error) {
    if (output && output.state !== 'finalized') await output.cancel();
    throw error;
  } finally {
    stopPhotos.clear();
    if (scene) scene.destroy();
    else if (scenePromise) scenePromise.then((lateScene) => lateScene.destroy(), () => undefined);
    container.remove();
  }
}
