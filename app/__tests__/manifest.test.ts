import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import manifest from '@/app/manifest';
import { metadata, viewport } from '@/app/layout';

describe('PWA manifest and app metadata', () => {
  it('declares a standalone app at the site root', () => {
    const m = manifest();
    expect(m).toMatchObject({
      name: 'Cashight',
      short_name: 'Cashight',
      id: '/',
      start_url: '/',
      scope: '/',
      display: 'standalone',
      background_color: '#121212',
      theme_color: '#121212',
    });
  });

  it('ships any + maskable icons at 192 and 512', () => {
    const icons = manifest().icons!;
    for (const size of ['192x192', '512x512'])
      for (const purpose of ['any', 'maskable'])
        expect(icons).toContainEqual(
          expect.objectContaining({ sizes: size, purpose, type: 'image/png' }),
        );
  });

  it('every manifest icon file exists in public/', () => {
    for (const icon of manifest().icons!) expect(existsSync(join('public', icon.src))).toBe(true);
  });

  it('sets iOS web-app metadata and safe-area viewport', () => {
    expect(metadata.appleWebApp).toMatchObject({
      capable: true,
      title: 'Cashight',
      statusBarStyle: 'black-translucent',
    });
    expect(viewport).toMatchObject({ viewportFit: 'cover' });
    expect(viewport.themeColor).toEqual([
      { media: '(prefers-color-scheme: light)', color: '#fafafa' },
      { media: '(prefers-color-scheme: dark)', color: '#121212' },
    ]);
  });
});
