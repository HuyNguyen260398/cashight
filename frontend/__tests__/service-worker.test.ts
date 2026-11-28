import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { loadServiceWorker } from './helpers/sw-harness';

const ORIGIN = 'https://cashight.nghuy.link';
const source = () => readFileSync(path.resolve(__dirname, '../../public/sw.js'), 'utf8');
const load = () => loadServiceWorker(source(), { origin: ORIGIN });
const CACHE = 'cashight-shell-__BUILD_ID__';

function nav(url: string) {
  const req = new Request(`${ORIGIN}${url}`);
  Object.defineProperty(req, 'mode', { value: 'navigate' });
  return req;
}

describe('service worker', () => {
  it('passes through cross-origin requests (API, S3, Cognito)', async () => {
    const sw = load();
    const res = await sw.dispatchFetch(new Request('https://api.cashight.nghuy.link/dashboard'));
    expect(res).toBe('passthrough');
    expect(await sw.caches.keys()).toEqual([]);
    expect(sw.fetchMock.calls).toHaveLength(0);
  });

  it('passes through non-GET same-origin requests', async () => {
    const sw = load();
    const res = await sw.dispatchFetch(new Request(`${ORIGIN}/_next/static/a.js`, { method: 'POST', body: 'x' }));
    expect(res).toBe('passthrough');
    expect(await sw.caches.keys()).toEqual([]);
  });

  it('never intercepts /sw.js', async () => {
    const sw = load();
    expect(await sw.dispatchFetch(new Request(`${ORIGIN}/sw.js`))).toBe('passthrough');
  });

  it('serves /_next/static/* cache-first and stores misses', async () => {
    const sw = load();
    sw.fetchMock.impl = async () => new Response('chunk');
    const url = `${ORIGIN}/_next/static/chunks/a.js`;
    const first = await sw.dispatchFetch(new Request(url));
    expect(await (first as Response).text()).toBe('chunk');
    expect(sw.fetchMock.calls).toHaveLength(1);
    const second = await sw.dispatchFetch(new Request(url));
    expect(await (second as Response).text()).toBe('chunk');
    expect(sw.fetchMock.calls).toHaveLength(1);
  });

  it('does not cache non-ok static responses', async () => {
    const sw = load();
    sw.fetchMock.impl = async () => new Response('nope', { status: 404 });
    await sw.dispatchFetch(new Request(`${ORIGIN}/_next/static/missing.js`));
    await sw.dispatchFetch(new Request(`${ORIGIN}/_next/static/missing.js`));
    expect(sw.fetchMock.calls).toHaveLength(2);
  });

  it('serves /icons/* cache-first', async () => {
    const sw = load();
    sw.fetchMock.impl = async () => new Response('png');
    const url = `${ORIGIN}/icons/icon-192.png`;
    await sw.dispatchFetch(new Request(url));
    const second = await sw.dispatchFetch(new Request(url));
    expect(await (second as Response).text()).toBe('png');
    expect(sw.fetchMock.calls).toHaveLength(1);
  });

  it('navigations are network-first and refresh the cache', async () => {
    const sw = load();
    await sw.dispatchInstall();
    sw.fetchMock.impl = async () => new Response('v1');
    expect(await ((await sw.dispatchFetch(nav('/statements/'))) as Response).text()).toBe('v1');
    sw.fetchMock.impl = async () => new Response('v2');
    expect(await ((await sw.dispatchFetch(nav('/statements/'))) as Response).text()).toBe('v2');
    sw.fetchMock.impl = async () => {
      throw new TypeError('offline');
    };
    expect(await ((await sw.dispatchFetch(nav('/statements/'))) as Response).text()).toBe('v2');
  });

  it('navigation falls back to the cached page, then /offline/, when the network fails', async () => {
    const sw = load();
    sw.fetchMock.impl = async (req) => new Response(`body:${new URL(req.url).pathname}`);
    await sw.dispatchInstall();
    sw.fetchMock.impl = async () => {
      throw new TypeError('offline');
    };
    const res = (await sw.dispatchFetch(nav('/statements/'))) as Response;
    expect(await res.text()).toBe('body:/offline/');
  });

  it('install pre-caches / and /offline/', async () => {
    const sw = load();
    sw.fetchMock.impl = async (req) => new Response(`body:${new URL(req.url).pathname}`);
    await sw.dispatchInstall();
    expect(sw.fetchMock.calls.map((r) => new URL(r.url).pathname).sort()).toEqual(['/', '/offline/']);
    expect(await sw.caches.keys()).toEqual([CACHE]);
    const cache = await sw.caches.open(CACHE);
    expect(await (await cache.match('/'))!.text()).toBe('body:/');
    expect(await (await cache.match('/offline/'))!.text()).toBe('body:/offline/');
  });

  it('install fails when /offline/ is not ok', async () => {
    const sw = load();
    sw.fetchMock.impl = async (req) =>
      new URL(req.url).pathname === '/offline/' ? new Response('nf', { status: 404 }) : new Response('ok');
    await expect(sw.dispatchInstall()).rejects.toThrow();
  });

  it('returns but does not cache HTML served for a missing static asset (SPA fallback)', async () => {
    const sw = load();
    sw.fetchMock.impl = async () =>
      new Response('<html></html>', { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
    const url = `${ORIGIN}/_next/static/chunks/x.js`;
    const res = (await sw.dispatchFetch(new Request(url))) as Response;
    expect(await res.text()).toBe('<html></html>');
    await sw.dispatchFetch(new Request(url));
    expect(sw.fetchMock.calls).toHaveLength(2);
  });

  it('activate deletes other cashight-shell-* caches but keeps unrelated caches', async () => {
    const sw = load();
    await sw.caches.open(CACHE);
    await sw.caches.open('cashight-shell-old');
    await sw.caches.open('unrelated');
    await sw.dispatchActivate();
    expect((await sw.caches.keys()).sort()).toEqual([CACHE, 'unrelated']);
    expect(sw.claimCalls).toBe(1);
  });

  it('SKIP_WAITING message calls skipWaiting', () => {
    const sw = load();
    sw.dispatchMessage({ type: 'OTHER' });
    expect(sw.skipWaitingCalls).toBe(0);
    sw.dispatchMessage({ type: 'SKIP_WAITING' });
    expect(sw.skipWaitingCalls).toBe(1);
  });
});
