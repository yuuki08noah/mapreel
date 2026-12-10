// OWNER: services agent.
import type { LngLat, TravelMode } from '../core/types';

/** Path from `from` to `to` including both endpoints. Never rejects for routing failure:
 *  falls back to a densified straight/great-circle line and reports `fallback: true`. Rejects only on abort. */
export async function routeLeg(_from: LngLat, _to: LngLat, _mode: TravelMode, _signal?: AbortSignal): Promise<{ geometry: LngLat[]; fallback: boolean }> {
  throw new Error('not implemented');
}

/** Great-circle (flight/sea) or straight densified path, no network. */
export function directPath(_from: LngLat, _to: LngLat, _mode: TravelMode): LngLat[] {
  throw new Error('not implemented');
}
