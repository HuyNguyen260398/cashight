import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// scripts/v2-gke/*.sh with stub CLIs first on PATH. Every stub appends
// "<tool> <args>" to $CALLS.
const root = path.resolve(__dirname, '../..');
const bootstrap = path.join(root, 'scripts/v2-gke/bootstrap-project.sh');

let dir: string;
let calls: string;

function stub(name: string, body: string) {
  const file = path.join(dir, 'bin', name);
  writeFileSync(file, `#!/usr/bin/env bash\necho "${name} $*" >> "$CALLS"\n${body}\n`);
  chmodSync(file, 0o755);
}

function run(script: string, args: string[], env: Record<string, string> = {}) {
  return spawnSync('bash', [script, ...args], {
    cwd: root,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${path.join(dir, 'bin')}:${process.env.PATH}`,
      CALLS: calls,
      ...env,
    },
  });
}

function recorded() {
  return readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean);
}

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'v2-gke-scripts-'));
  mkdirSync(path.join(dir, 'bin'));
  calls = path.join(dir, 'calls.log');
  writeFileSync(calls, '');
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function stubGcloud({ projectExists = true, billingEnabled = true, lookupFails = false } = {}) {
  stub(
    'gcloud',
    `case "$*" in
  "projects list"*) ${lookupFails ? 'echo "ERROR: PERMISSION_DENIED" >&2; exit 1' : projectExists ? 'echo cashight' : 'true'} ;;
  "billing projects describe"*) echo ${billingEnabled ? 'True' : 'False'} ;;
esac
exit 0`,
  );
}

describe('bootstrap-project.sh', () => {
  it('exits 1 with a usage message and no gcloud calls on the wrong arg count', () => {
    stubGcloud();
    const result = run(bootstrap, ['only-one']);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('usage');
    expect(recorded()).toEqual([]);
  });

  it('creates and links nothing when the project exists with billing, and enables both APIs once', () => {
    stubGcloud();
    const result = run(bootstrap, ['cashight', 'AAAA-BBBB-CCCC']);
    expect(result.status).toBe(0);
    const log = recorded();
    expect(log.some((l) => l.includes('projects create'))).toBe(false);
    expect(log.some((l) => l.includes('billing projects link'))).toBe(false);
    const enables = log.filter((l) => l.includes('services enable'));
    expect(enables).toHaveLength(1);
    expect(enables[0]).toContain('cloudresourcemanager.googleapis.com');
    expect(enables[0]).toContain('serviceusage.googleapis.com');
    expect(result.stdout).toContain('gcloud auth application-default login');
    expect(result.stdout).toContain('set-quota-project cashight');
  });

  it('creates the project when it is missing', () => {
    stubGcloud({ projectExists: false });
    const result = run(bootstrap, ['cashight', 'AAAA-BBBB-CCCC']);
    expect(result.status).toBe(0);
    expect(recorded().some((l) => l.includes('projects create cashight'))).toBe(true);
  });

  it('links billing when it is disabled', () => {
    stubGcloud({ billingEnabled: false });
    const result = run(bootstrap, ['cashight', 'AAAA-BBBB-CCCC']);
    expect(result.status).toBe(0);
    expect(
      recorded().some((l) => l.includes('billing projects link cashight') && l.includes('AAAA-BBBB-CCCC')),
    ).toBe(true);
  });

  it('fails loudly, creating and changing nothing, when the project lookup errors', () => {
    stubGcloud({ lookupFails: true });
    const result = run(bootstrap, ['cashight', 'AAAA-BBBB-CCCC']);
    expect(result.status).not.toBe(0);
    const log = recorded();
    expect(log.some((l) => l.includes('projects create'))).toBe(false);
    expect(log.some((l) => l.includes('billing projects link'))).toBe(false);
    expect(log.some((l) => l.includes('services enable'))).toBe(false);
  });
});
