/* Cashight service worker: caches the app shell only.
 * Never intercepts cross-origin requests, non-GET requests or /sw.js, so no
 * API, S3, Cognito or Gemini response ever reaches Cache Storage.
 * __BUILD_ID__ is stamped at build time. */
const CACHE = 'cashight-shell-__BUILD_ID__';
const SHELL_PAGES = ['/', '/offline/'];
/** Icons the shell renders without a hashed URL (the top-bar logo). */
const SHELL_ICONS = ['/icon.svg'];
/** Root-level icons Next emits for <head>; served cache-first like chunks. */
const ICON_PATHS = ['/icon.svg', '/apple-icon.png', '/favicon.ico'];

/* Same-origin assets a page's HTML references: Next's static chunks (in
 * <script>/<link> tags and in the inline flight payload, where they appear
 * JSON-escaped) and the <head> icons. Only root-relative URLs that start
 * right after a quote, '(' or '=' match, so absolute cross-origin URLs that
 * happen to contain /_next/static/ are skipped. */
const ASSET_URL = /(?<=["'(=])\/(?:_next\/static\/[^"'\s\\<>)]+|(?:icon\.svg|apple-icon\.png|favicon\.ico)(?:\?[^"'\s\\<>)]*)?)/g;

function assetsReferencedBy(html) {
  return html.match(ASSET_URL) || [];
}

/* The prerendered pages are empty until their JS runs, so the HTML alone
 * is a blank screen offline. Cache each page together with every asset it
 * references; like Cache.addAll, any failure fails the whole install. A
 * static asset answered with HTML is CloudFront's missing-object fallback
 * and counts as a failure. */
async function precacheShell() {
  const pages = await Promise.all(
    SHELL_PAGES.map(async (path) => {
      const response = await fetch(path);
      if (!response.ok) throw new TypeError(`precache ${path}: ${response.status}`);
      return [path, response];
    }),
  );
  const assets = new Set(SHELL_ICONS);
  for (const [, response] of pages) {
    for (const url of assetsReferencedBy(await response.clone().text())) assets.add(url);
  }
  const fetched = await Promise.all(
    [...assets].map(async (url) => {
      const response = await fetch(url);
      const type = response.headers.get('content-type') || '';
      if (!response.ok || type.includes('text/html')) {
        throw new TypeError(`precache ${url}: ${response.status} ${type}`);
      }
      return [url, response];
    }),
  );
  const cache = await caches.open(CACHE);
  await Promise.all([...fetched, ...pages].map(([url, response]) => cache.put(url, response)));
}

self.addEventListener('install', (event) => {
  event.waitUntil(precacheShell());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith('cashight-shell-') && key !== CACHE)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

function isCacheFirstAsset(pathname) {
  return (
    pathname.startsWith('/_next/static/') || pathname.startsWith('/icons/') || ICON_PATHS.includes(pathname)
  );
}

async function cacheFirst(request) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(request);
  if (hit) return hit;
  const response = await fetch(request);
  // CloudFront maps missing objects to 200 /index.html; a static asset or icon is never HTML.
  const type = response.headers.get('content-type') || '';
  if (response.ok && !type.includes('text/html')) await cache.put(request, response.clone());
  return response;
}

async function networkFirstNavigation(request) {
  const cache = await caches.open(CACHE);
  try {
    const response = await fetch(request);
    if (response.ok) await cache.put(request, response.clone());
    return response;
  } catch (err) {
    const cached = await cache.match(request);
    if (cached) return cached;
    const offline = await cache.match('/offline/');
    if (offline) return offline;
    throw err;
  }
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname === '/sw.js') return;

  if (isCacheFirstAsset(url.pathname)) {
    event.respondWith(cacheFirst(request));
  } else if (request.mode === 'navigate') {
    event.respondWith(networkFirstNavigation(request));
  }
});
