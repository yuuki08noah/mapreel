// Mapreel service worker: keeps the app shell and the map resources already seen available offline.
// Hand-written and served unbundled from the site root so that its scope covers the landing page and ./app/.
// Every URL is derived from the registration scope: the site also runs under a GitHub Pages project path.

const SHELL_CACHE = 'mapreel-shell-v1';
const MAP_CACHE = 'mapreel-map-v1';
const META_CACHE = 'mapreel-meta-v1';
const CURRENT_CACHES = [SHELL_CACHE, MAP_CACHE, META_CACHE];

const SCOPE = self.registration.scope;
const APP_SHELL = new URL('app/', SCOPE).href;
const ASSETS = new URL('assets/', SCOPE).href;
const WORKER_SCRIPT = self.location.href;
const CRAWL_RECORD = new URL('crawled-pages', SCOPE).href;
const PAGES = [APP_SHELL, SCOPE];
const PRECACHE_EXTRAS = ['./', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png'];

// Keep in step with the sources in src/map/styles.ts; tiles and glyphs of other hosts are still recognised by shape.
const MAP_HOSTS = ['tiles.openfreemap.org', 'server.arcgisonline.com'];
const TILE_PATH = /\/\d+\/\d+\/\d+(?:\.[a-z0-9]+)?$/i;
const VECTOR_DATA = /\.(?:pbf|mvt)$/i;
const IMAGE_DATA = /\.(?:png|jpe?g|webp|avif)$/i;
const MAP_CACHE_LIMIT = 2000;
/** Trimming goes this far below the limit so it does not run again on the very next tile. */
const MAP_CACHE_TRIM_TO = 1800;
const MAP_STORES_BETWEEN_TRIMS = 50;
const STORED_AT_HEADER = 'x-mapreel-stored-at';
/** A hit on an entry older than this moves it to the young end of the cache, so trimming drops unused areas first. */
const RECENCY_REFRESH_MS = 24 * 60 * 60 * 1000;

const HASHED_FILE = /["'`](?:\.\/)?([\w.@~-]+-[\w-]{8}\.[a-z0-9]+)["'`]/g;
const HTML_REFERENCE = /(?:src|href)=["']([^"'#?]+)["']/g;
const CSS_REFERENCE = /url\(\s*["']?([^"')]+?)["']?\s*\)/g;
const CODE_FILE = /\.(?:js|mjs|css)$/;
const DATA_FILE = /\.(?:json|wasm)$/;
const CRAWL_CONCURRENCY = 4;

self.addEventListener('install', (event) => {
  // Hashed assets of the running build stay in the same cache, so taking over an open page is safe.
  self.skipWaiting();
  event.waitUntil(
    caches.open(SHELL_CACHE).then(async (cache) => {
      await cache.add(new Request(APP_SHELL, { cache: 'reload' }));
      // Nice to have offline, but not worth failing the install over.
      await Promise.allSettled(PRECACHE_EXTRAS.map((path) => cache.add(new URL(path, SCOPE).href)));
    }),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) {
        if (name.startsWith('mapreel-') && !CURRENT_CACHES.includes(name)) await caches.delete(name);
      }
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('message', (event) => {
  const message = event.data;
  if (!message) return;
  if (message.type === 'activate') {
    // An updated worker waits until the page asks: swapping it under a running editor could mix two builds.
    self.skipWaiting();
  } else if (message.type === 'warm' && Array.isArray(message.urls)) {
    event.waitUntil(warm(message.urls));
  } else if (message.type === 'check') {
    event.waitUntil(checkAppShell());
  }
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET' || request.headers.has('range')) return;
  const url = new URL(request.url);
  if (url.origin === self.location.origin) {
    if (!request.url.startsWith(SCOPE) || request.url === WORKER_SCRIPT) return;
    if (request.mode === 'navigate') event.respondWith(servePage(event, request, url));
    else if (request.url.startsWith(ASSETS)) event.respondWith(serveAsset(event, request));
    else event.respondWith(serveRevalidated(event, SHELL_CACHE, request, 'basic'));
    return;
  }
  if (request.mode === 'no-cors' || !url.protocol.startsWith('http')) return;
  const kind = mapResourceKind(url);
  if (kind === 'data') event.respondWith(serveMapData(event, request));
  else if (kind === 'document') event.respondWith(serveRevalidated(event, MAP_CACHE, request, 'cors'));
});

/** Tiles, glyphs and sprite images never change under their URL; style and source documents do. */
function mapResourceKind(url) {
  if (TILE_PATH.test(url.pathname) || VECTOR_DATA.test(url.pathname)) return 'data';
  if (!MAP_HOSTS.includes(url.hostname)) return null;
  return IMAGE_DATA.test(url.pathname) ? 'data' : 'document';
}

const PAGE_NETWORK_TIMEOUT_MS = 3500;

/** Network first, so a deploy reaches every user on their next visit; the cache answers only when offline or slow. */
async function servePage(event, request, url) {
  const key = url.origin + url.pathname;
  const cache = await caches.open(SHELL_CACHE);
  const network = refreshPage(cache, request, key, null);
  event.waitUntil(network.catch(() => undefined));
  try {
    return await Promise.race([
      network,
      new Promise((_, reject) => setTimeout(() => reject(new Error('slow network')), PAGE_NETWORK_TIMEOUT_MS)),
    ]);
  } catch {
    const cached = (await cache.match(key)) ?? (key.startsWith(APP_SHELL) ? await cache.match(APP_SHELL) : undefined);
    if (cached) return cached;
    return network;
  }
}

/** Stores a freshly fetched page. Given the text of the app shell it replaces, tells the open windows when the
 *  new one differs from what they run. */
async function refreshPage(cache, request, key, previousText) {
  const response = await fetch(request);
  if (!response.ok || response.type !== 'basic') return response;
  const fresh = response.clone();
  const changed = previousText !== null && (await previousText) !== (await fresh.clone().text());
  await cache.put(key, fresh);
  if (changed) {
    for (const client of await self.clients.matchAll({ type: 'window' })) client.postMessage({ type: 'shell-updated' });
  }
  return response;
}

async function checkAppShell() {
  const cache = await caches.open(SHELL_CACHE);
  const previous = await cache.match(APP_SHELL);
  if (previous) await refreshPage(cache, new Request(APP_SHELL, { cache: 'no-cache' }), APP_SHELL, previous.text()).catch(() => undefined);
}

/** Build output under assets/ is content-hashed: a cached copy is always right, whatever query a loader appends. */
async function serveAsset(event, request) {
  const key = request.url.split('?')[0];
  const cache = await caches.open(SHELL_CACHE);
  const cached = await cache.match(key, { ignoreVary: true });
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok && response.type === 'basic') event.waitUntil(cache.put(key, response.clone()));
  return response;
}

async function serveRevalidated(event, cacheName, request, expectedType) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request, { ignoreVary: true });
  const refresh = fetch(request).then((response) => {
    if (response.status === 200 && response.type === expectedType) event.waitUntil(cache.put(request, response.clone()));
    return response;
  });
  if (!cached) return refresh;
  event.waitUntil(refresh.catch(() => undefined));
  return cached;
}

let mapStoresUntilTrim = 0;
let trimming = false;

function withStoredTime(response) {
  const headers = new Headers(response.headers);
  headers.set(STORED_AT_HEADER, String(Date.now()));
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

async function serveMapData(event, request) {
  const cache = await caches.open(MAP_CACHE);
  const cached = await cache.match(request, { ignoreVary: true });
  if (cached) {
    if (Date.now() - Number(cached.headers.get(STORED_AT_HEADER)) > RECENCY_REFRESH_MS) {
      event.waitUntil(cache.put(request, withStoredTime(cached.clone())).catch(() => undefined));
    }
    return cached;
  }
  const response = await fetch(request);
  // Opaque and partial answers stay out: their real size and status cannot be seen.
  if (response.status === 200 && response.type === 'cors') event.waitUntil(storeMapData(cache, request, response.clone()));
  return response;
}

async function storeMapData(cache, request, response) {
  try {
    await cache.put(request, withStoredTime(response));
  } catch {
    // Out of quota: make room right away instead of failing every following tile.
    mapStoresUntilTrim = 0;
  }
  mapStoresUntilTrim -= 1;
  if (mapStoresUntilTrim > 0 || trimming) return;
  mapStoresUntilTrim = MAP_STORES_BETWEEN_TRIMS;
  trimming = true;
  try {
    // Keys come back oldest first.
    const keys = await cache.keys();
    if (keys.length > MAP_CACHE_LIMIT) await Promise.all(keys.slice(0, keys.length - MAP_CACHE_TRIM_TO).map((key) => cache.delete(key)));
  } finally {
    trimming = false;
  }
}

/** Fills the shell cache after a page load: first what the page says it loaded, then all code its pages can reach,
 *  so an editor that was never opened online still opens offline. Files of older builds are dropped afterwards. */
async function warm(listedUrls) {
  const cache = await caches.open(SHELL_CACHE);
  const listed = [];
  for (const listedUrl of listedUrls) {
    if (typeof listedUrl !== 'string') continue;
    // Hashed files are the same whatever query a loader appends.
    const url = listedUrl.split(/[?#]/)[0];
    if (url.startsWith(SCOPE) && url !== WORKER_SCRIPT && !listed.includes(url)) listed.push(url);
  }
  await runPool(listed, (url) => fetchIntoCache(cache, url).catch(() => null));

  const pages = await Promise.all(PAGES.map((page) => cache.match(page).then((response) => (response ? response.text() : ''))));
  const meta = await caches.open(META_CACHE);
  const record = await meta.match(CRAWL_RECORD);
  const signature = pages.join('\n');
  if (record && (await record.text()) === signature) return;

  const live = await crawl(cache, pages);
  // No clean-up after an incomplete crawl, or while the page that asked still runs an older build than the cached one.
  if (!live || listed.some((url) => url.startsWith(ASSETS) && !live.has(url))) return;
  for (const request of await cache.keys()) {
    if (request.url.startsWith(ASSETS) && !live.has(request.url)) await cache.delete(request);
  }
  await meta.put(CRAWL_RECORD, new Response(signature));
}

async function runPool(items, task) {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await task(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(CRAWL_CONCURRENCY, items.length) }, worker));
}

/** Resolves to the cached or fetched response, `null` when the server has no such file; rejects when it cannot be reached. */
async function fetchIntoCache(cache, url) {
  const cached = await cache.match(url, { ignoreVary: true });
  if (cached) return cached;
  const response = await fetch(url);
  if (!response.ok || response.type !== 'basic') return null;
  await cache.put(url, response.clone());
  return response;
}

/** Returns every asset URL reachable from the given page sources, or `null` if part of the graph could not be read. */
async function crawl(cache, pages) {
  const live = new Set();
  const pending = [];
  let complete = true;
  const reach = (reference, base) => {
    let url;
    try {
      url = new URL(reference, base).href;
    } catch {
      return;
    }
    if (!url.startsWith(ASSETS) || live.has(url)) return;
    live.add(url);
    if (CODE_FILE.test(url) || DATA_FILE.test(url)) pending.push(url);
  };
  const reachAll = (text, pattern, base) => {
    for (const match of text.matchAll(pattern)) reach(match[1], base);
  };

  pages.forEach((html, index) => reachAll(html, HTML_REFERENCE, PAGES[index]));
  const read = async (url) => {
    try {
      const response = await fetchIntoCache(cache, url);
      if (!response) {
        live.delete(url);
      } else if (CODE_FILE.test(url)) {
        reachAll(await response.text(), url.endsWith('.css') ? CSS_REFERENCE : HASHED_FILE, url);
      }
    } catch {
      complete = false;
    }
  };
  while (pending.length > 0) await runPool(pending.splice(0), read);
  return complete ? live : null;
}
