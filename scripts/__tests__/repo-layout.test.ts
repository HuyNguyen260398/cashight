import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// Pins the repository layout: one production stack (GKE), with nothing it runs
// borrowed from a retired one
// (docs/superpowers/specs/2026-12-27-gke-only-layout-design.md).
const root = path.resolve(__dirname, '../..');
const read = (file: string) => readFileSync(path.join(root, file), 'utf8');

// yq is already a release-script dependency; no YAML package in the repo.
function yaml(file: string) {
  const out = spawnSync('yq', ['-o=json', '.', path.join(root, file)], { encoding: 'utf8' });
  if (out.status !== 0) throw new Error(out.stderr);
  return JSON.parse(out.stdout);
}

describe('the release workflow', () => {
  const file = '.github/workflows/v2-gke-release.yaml';
  const paths: string[] = yaml(file).on.push.paths;
  const called = [...new Set(read(file).match(/(?<=(?:bash|node) )scripts\/[\w./-]+/g))];

  it('calls scripts', () => {
    expect(called.length).toBeGreaterThan(8);
  });

  it('runs no script from a retired stack', () => {
    expect(called.filter((s) => /^scripts\/(platform|v2|v2-minimal)\//.test(s))).toEqual([]);
  });

  it.each(called)('%s exists and triggers a release when it changes', (script) => {
    expect(existsSync(path.join(root, script))).toBe(true);
    const covered = paths.some((p) => (p.endsWith('/**') ? script.startsWith(p.slice(0, -2)) : p === script));
    expect(covered).toBe(true);
  });
});
