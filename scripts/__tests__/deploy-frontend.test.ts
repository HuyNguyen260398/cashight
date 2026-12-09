import { describe, expect, it } from 'vitest';

import { INVALIDATION_PATHS, cacheControlFor } from '../deploy-frontend.mjs';

describe('deploy-frontend', () => {
  it('never caches the worker or manifest', () => {
    expect(cacheControlFor('sw.js')).toBe('no-cache');
    expect(cacheControlFor('manifest.webmanifest')).toBe('no-cache');
  });

  it('keeps short caching for other assets and immutable for _next/static', () => {
    expect(cacheControlFor('icons/icon-192.png')).toBe('public, max-age=60');
    expect(cacheControlFor('_next/static/a.js')).toBe('public, max-age=31536000, immutable');
  });

  it('invalidates the worker, manifest, offline page and aws routes', () => {
    for (const p of ['/sw.js', '/manifest.webmanifest', '/offline/*', '/aws/*']) {
      expect(INVALIDATION_PATHS).toContain(p);
    }
  });
});
