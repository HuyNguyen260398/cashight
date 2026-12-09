import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { stampServiceWorker } from '../stamp-sw.mjs';

function tempDir(sw: string) {
  const dir = mkdtempSync(path.join(tmpdir(), 'stamp-sw-'));
  writeFileSync(path.join(dir, 'sw.js'), sw);
  return dir;
}

describe('stampServiceWorker', () => {
  it('replaces every placeholder', () => {
    const dir = tempDir("const A='x-__BUILD_ID__'; const B='__BUILD_ID__';");
    stampServiceWorker(dir, 'abc123');
    const out = readFileSync(path.join(dir, 'sw.js'), 'utf8');
    expect(out).toBe("const A='x-abc123'; const B='abc123';");
  });

  it('throws when the placeholder is absent', () => {
    const dir = tempDir('nothing here');
    expect(() => stampServiceWorker(dir, 'abc123')).toThrow(/placeholder/);
  });
});
