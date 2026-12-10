/** Shortest turn a photo gets on screen; a hold too short for every photo shows only the first ones that fit. */
export const MIN_PHOTO_SECONDS = 0.5;

/** How many of a stop's photos get a turn during a hold of `holdSeconds`. */
export function photoSlotCount(holdSeconds: number, photoCount: number): number {
  if (photoCount <= 0) return 0;
  // The epsilon keeps a hold of exactly n turns from losing one to floating-point division.
  const fitting = Math.floor(holdSeconds / MIN_PHOTO_SECONDS + 1e-6);
  return Math.max(1, Math.min(photoCount, fitting));
}

/** Index of the photo on screen `elapsedSeconds` into a hold split into `slotCount` equal turns. */
export function photoSlotAt(elapsedSeconds: number, holdSeconds: number, slotCount: number): number {
  if (slotCount <= 1 || holdSeconds <= 0) return 0;
  const slot = Math.floor((elapsedSeconds / holdSeconds) * slotCount);
  return slot < 0 ? 0 : slot >= slotCount ? slotCount - 1 : slot;
}
