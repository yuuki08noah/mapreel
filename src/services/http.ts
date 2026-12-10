const REQUEST_TIMEOUT_MS = 12_000;

/** GET + JSON with a timeout, so a stalled request cannot block a serialized queue forever.
 *  Sends no custom headers: the request stays CORS-simple (no preflight). */
export async function fetchJson<Body>(url: string, signal?: AbortSignal): Promise<Body> {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const response = await fetch(url, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${new URL(url).host}`);
  return (await response.json()) as Body;
}
