import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// scripts/v2-minimal/deploy-workers.sh and api-endpoint.sh.
// They run with stub CLIs first on PATH; each stub appends "<tool> <args>"
// to $CALLS so the tests can assert what ran, and in which order.
const root = path.resolve(__dirname, '../..');
const scripts = {
  deployWorkers: path.join(root, 'scripts/v2-minimal/deploy-workers.sh'),
  apiEndpoint: path.join(root, 'scripts/v2-minimal/api-endpoint.sh'),
};

const PARSER = 'cashight-v2-parser-worker';
const INVOICE = 'cashight-v2-invoice-parser-worker';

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
      POLL_SECONDS: '0',
      ...env,
    },
  });
}

function recorded() {
  return readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean);
}

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'v2-minimal-release-'));
  mkdirSync(path.join(dir, 'bin'));
  calls = path.join(dir, 'calls.log');
  writeFileSync(calls, '');
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

// ── deploy-workers.sh ────────────────────────────────────────────────────────

describe('deploy-workers.sh', () => {
  function distWithWorkers() {
    const dist = path.join(dir, 'dist');
    for (const name of ['parser-worker', 'invoice-parser-worker']) {
      mkdirSync(path.join(dist, name), { recursive: true });
      writeFileSync(path.join(dist, name, 'index.js'), 'exports.handler = async () => {};');
      writeFileSync(path.join(dist, name, 'pdf.worker.mjs'), '// worker');
    }
    return dist;
  }

  it('records both live versions before updating any code, then publishes and moves the aliases', () => {
    const state = path.join(dir, 'state');
    writeFileSync(state, '');
    stub(
      'aws',
      `case "$*" in
  *"get-alias"*"${INVOICE}"*) echo 3 ;;
  *"get-alias"*"${PARSER}"*) echo 7 ;;
  *"update-function-code"*"${INVOICE}"*) echo 4 ;;
  *"update-function-code"*"${PARSER}"*) echo 8 ;;
  *"update-function-code"*) echo "state at update: $(cat '${state}' | tr '\\n' ' ')" >> "$CALLS" ;;
esac
exit 0`,
    );
    const result = run(scripts.deployWorkers, [distWithWorkers(), state]);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(readFileSync(state, 'utf8')).toBe(`${PARSER}=7\n${INVOICE}=3\n`);

    const log = recorded();
    const lastGetAlias = log.findLastIndex((l) => l.includes('get-alias'));
    const firstUpdate = log.findIndex((l) => l.includes('update-function-code'));
    expect(lastGetAlias).toBeGreaterThan(-1);
    expect(firstUpdate).toBeGreaterThan(lastGetAlias);
    expect(log.some((l) => l.includes('update-function-code') && l.includes('--publish') && l.includes('--zip-file fileb://'))).toBe(true);
    expect(log).toContainEqual(expect.stringContaining(`update-alias --function-name ${PARSER} --name live --function-version 8`));
    expect(log).toContainEqual(expect.stringContaining(`update-alias --function-name ${INVOICE} --name live --function-version 4`));
    // The alias moves only after the function finished updating.
    const wait = log.findIndex((l) => l.includes('wait function-updated') && l.includes(PARSER));
    const alias = log.findIndex((l) => l.includes('update-alias') && l.includes(PARSER));
    expect(wait).toBeGreaterThan(-1);
    expect(alias).toBeGreaterThan(wait);
  });

  it('fails before touching code when a worker bundle is missing', () => {
    const state = path.join(dir, 'state');
    writeFileSync(state, '');
    stub('aws', 'echo 1');
    const result = run(scripts.deployWorkers, [path.join(dir, 'empty'), state]);
    expect(result.status).toBe(1);
    expect(recorded().filter((l) => l.includes('update-function-code'))).toEqual([]);
  });
});

// ── api-endpoint.sh ──────────────────────────────────────────────────────────

describe('api-endpoint.sh', () => {
  const ALB = 'k8s-cashight-0123456789-111111111.ap-southeast-1.elb.amazonaws.com';

  function stubs({ apiResolves, albResolves = true, ingress = ALB }: { apiResolves: boolean; albResolves?: boolean; ingress?: string }) {
    stub('kubectl', `echo '${ingress}'`);
    stub(
      'getent',
      `case "$*" in
  *api.cashight-v2.nghuy.link*) ${apiResolves ? "echo '203.0.113.7 api.cashight-v2.nghuy.link'" : 'exit 2'} ;;
  *${ALB}*) ${albResolves ? `echo '203.0.113.9 ${ALB}'` : 'exit 2'} ;;
  *) exit 2 ;;
esac`,
    );
  }

  it('prints nothing once the API hostname resolves', () => {
    stubs({ apiResolves: true });
    const result = run(scripts.apiEndpoint, ['api.cashight-v2.nghuy.link', '5']);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe('');
  });

  it('prints the ALB hostname while the API hostname has no record', () => {
    stubs({ apiResolves: false });
    const result = run(scripts.apiEndpoint, ['api.cashight-v2.nghuy.link', '5']);
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe(ALB);
    expect(result.stderr).toContain('apply.sh');
  });

  it('fails when the Ingress never gets an ALB', () => {
    stubs({ apiResolves: false, ingress: '' });
    const result = run(scripts.apiEndpoint, ['api.cashight-v2.nghuy.link', '1']);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
  });

  it('fails when the ALB hostname never resolves', () => {
    stubs({ apiResolves: false, albResolves: false });
    const result = run(scripts.apiEndpoint, ['api.cashight-v2.nghuy.link', '1']);
    expect(result.status).toBe(1);
  });
});
