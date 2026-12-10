import type { Stop } from '../core/types';
import { photoSlotAt, photoSlotCount } from './photoSlots';

export interface PhotoDecoder {
  /** Shared, cached thumbnail. The caller must not close it. */
  thumbnail(id: string): Promise<ImageBitmap | null>;
  /** A decode at export size that the caller owns and closes, or null when the thumbnail is already sharp enough. */
  sharp(id: string, thumbnail: ImageBitmap): Promise<ImageBitmap | null>;
}

interface SharpDecode {
  ready: Promise<void>;
  bitmap: ImageBitmap | null;
  /** Its turn passed (or the export ended) before the decode arrived; the result is closed on arrival. */
  released: boolean;
}

/**
 * The bitmaps the overlay draws during an export: thumbnails of the photos that get a turn at the stop on screen,
 * with an export-sized decode swapped in for the photo being shown and the one after it. At most two export-sized
 * bitmaps are alive however many photos a stop has, and a decode that finishes after its turn or after the export
 * was cancelled is closed instead of leaking.
 */
export class StopPhotos {
  readonly bitmaps = new Map<string, ImageBitmap>();
  private readonly pinned = new Map<string, ImageBitmap>();
  private readonly thumbnails = new Map<string, ImageBitmap>();
  private readonly sharp = new Map<string, SharpDecode>();
  /** Photo ids with a turn at the current stop, in showing order. */
  private turns: string[] = [];
  private holdSeconds = 0;
  private focusedTurn = -1;
  private generation = 0;

  constructor(private readonly decoder: PhotoDecoder) {}

  /** Keeps a shared bitmap (the logo) available through every stop. */
  pin(id: string, bitmap: ImageBitmap): void {
    this.pinned.set(id, bitmap);
    this.bitmaps.set(id, bitmap);
  }

  /** Loads the thumbnails of the photos that get a turn during a hold of `holdSeconds` at `stop`. */
  async show(stop: Stop | undefined, holdSeconds: number): Promise<void> {
    this.reset();
    if (!stop) return;
    const generation = this.generation;
    const turnLimit = photoSlotCount(holdSeconds, stop.photoIds.length);
    const turns: string[] = [];
    for (const id of stop.photoIds) {
      if (turns.length >= turnLimit) break;
      let thumbnail: ImageBitmap | null = null;
      try {
        thumbnail = await this.decoder.thumbnail(id);
      } catch (error) {
        console.warn(`Photo ${id} could not be decoded; leaving it out of the export.`, error);
      }
      if (generation !== this.generation) return;
      if (!thumbnail) continue;
      turns.push(id);
      this.thumbnails.set(id, thumbnail);
      this.bitmaps.set(id, thumbnail);
    }
    this.turns = turns;
    this.holdSeconds = holdSeconds;
  }

  /**
   * Call before drawing each frame of the hold. Returns a promise to await when the photo on screen changed and
   * its export-sized decode is still under way, otherwise null (nothing to wait for, nothing allocated).
   */
  focus(elapsedSeconds: number): Promise<void> | null {
    if (this.turns.length === 0) return null;
    const turn = photoSlotAt(elapsedSeconds, this.holdSeconds, this.turns.length);
    if (turn === this.focusedTurn) return null;
    this.focusedTurn = turn;
    const current = this.turns[turn];
    const next: string | undefined = this.turns[turn + 1];
    for (const [id, decode] of this.sharp) {
      if (id !== current && id !== next) this.release(id, decode);
    }
    const ready = this.sharpen(current);
    // Decoded one turn ahead so the change of photo does not stall on it.
    if (next !== undefined) void this.sharpen(next);
    return ready;
  }

  /** Ends the export: drops every bitmap and closes the owned ones, including decodes still in flight. */
  clear(): void {
    this.reset();
    this.pinned.clear();
    this.bitmaps.clear();
  }

  private reset(): void {
    this.generation += 1;
    for (const [id, decode] of this.sharp) this.release(id, decode);
    this.turns = [];
    this.focusedTurn = -1;
    this.thumbnails.clear();
    this.bitmaps.clear();
    for (const [id, bitmap] of this.pinned) this.bitmaps.set(id, bitmap);
  }

  private sharpen(id: string): Promise<void> {
    const existing = this.sharp.get(id);
    if (existing) return existing.ready;
    const thumbnail = this.thumbnails.get(id);
    if (!thumbnail) return Promise.resolve();
    const decode: SharpDecode = { ready: Promise.resolve(), bitmap: null, released: false };
    decode.ready = this.decoder.sharp(id, thumbnail).then(
      (bitmap) => {
        if (!bitmap) return;
        if (decode.released) {
          bitmap.close();
          return;
        }
        decode.bitmap = bitmap;
        this.bitmaps.set(id, bitmap);
      },
      (error: unknown) => console.warn(`Photo ${id} could not be decoded at export size; using its thumbnail.`, error),
    );
    this.sharp.set(id, decode);
    return decode.ready;
  }

  private release(id: string, decode: SharpDecode): void {
    decode.released = true;
    this.sharp.delete(id);
    if (!decode.bitmap) return;
    const thumbnail = this.thumbnails.get(id);
    if (thumbnail && this.bitmaps.get(id) === decode.bitmap) this.bitmaps.set(id, thumbnail);
    decode.bitmap.close();
    decode.bitmap = null;
  }
}
