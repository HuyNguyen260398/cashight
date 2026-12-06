import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// scripts/v2-gke/*.sh with stub CLIs first on PATH. Every stub appends
// "<tool> <args>" to $CALLS.
const root = path.resolve(__dirname, '../..');
const bootstrap = path.join(root, 'scripts/v2-gke/bootstrap-project.sh');
const apiEndpoint = path.join(root, 'scripts/v2-gke/api-endpoint.sh');
const teardown = path.join(root, 'scripts/v2-gke/teardown.sh');
const deployWorkers = path.join(root, 'scripts/v2-workers/deploy-workers.sh');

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

const API_HOST = 'api.cashight-gcp.nghuy.link';
const GATEWAY_IP = '34.120.79.4';

describe('api-endpoint.sh', () => {
  function stubEndpoint({ address = GATEWAY_IP, resolves = '' } = {}) {
    stub(
      'kubectl',
      `case "$*" in
  *"get gateway cashight -n cashight"*) echo -n "${address}" ;;
esac
exit 0`,
    );
    stub('dig', `echo -n "${resolves}"; exit 0`);
  }

  it('exits 1 with a usage message on no arguments', () => {
    stubEndpoint();
    const result = run(apiEndpoint, []);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('usage');
  });

  it('prints nothing when the API hostname already resolves to the Gateway address', () => {
    stubEndpoint({ resolves: `${GATEWAY_IP}\n` });
    const result = run(apiEndpoint, [API_HOST], { POLL_SECONDS: '0' });
    expect(result.status).toBe(0);
    expect(result.stdout).toBe('');
    expect(recorded().some((l) => l.startsWith('dig') && l.includes(API_HOST))).toBe(true);
  });

  it('prints the bare Gateway address when the hostname does not resolve yet', () => {
    stubEndpoint({ resolves: '' });
    const result = run(apiEndpoint, [API_HOST], { POLL_SECONDS: '0' });
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(`${GATEWAY_IP}\n`);
  });

  it('prints the Gateway address when the hostname resolves elsewhere', () => {
    stubEndpoint({ resolves: '203.0.113.7\n' });
    const result = run(apiEndpoint, [API_HOST], { POLL_SECONDS: '0' });
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(`${GATEWAY_IP}\n`);
  });

  it('exits 1 when the Gateway never gets an address', () => {
    stubEndpoint({ address: '' });
    const result = run(apiEndpoint, [API_HOST, '0'], { POLL_SECONDS: '0' });
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('no address');
  });
});

describe('teardown.sh', () => {
  const PHRASE = 'destroy cashight-v2-gke';

  function stubTeardown({ dnsLive = 'false', addressStatus = 'RESERVED', negs = '', clusterReachable = true } = {}) {
    stub(
      'terraform',
      `case "$*" in
  *"output -raw dns_live"*) echo -n "${dnsLive}" ;;
  *"output -raw project_id"*) echo -n cashight ;;
  *"output -raw cluster_name"*) echo -n cashight-v2-gke ;;
  *"output -raw cluster_location"*) echo -n asia-southeast1 ;;
  *"output -raw static_ip_name"*) echo -n cashight-v2-gke-api ;;
esac
exit 0`,
    );
    stub(
      'gcloud',
      `case "$*" in
  *"container clusters get-credentials"*) exit ${clusterReachable ? 0 : 1} ;;
  *"compute addresses describe"*) echo "${addressStatus}" ;;
  *"compute network-endpoint-groups list"*) echo -n "${negs}" ;;
esac
exit 0`,
    );
    stub('kubectl', 'exit 0');
  }

  const terraformCalls = () => recorded().filter((l) => l.startsWith('terraform '));
  const destroyed = () => terraformCalls().some((l) => l.includes('-destroy'));

  it('refuses without the literal phrase and makes no calls', () => {
    stubTeardown();
    for (const args of [[], ['destroy cashight-v2-min'], ['destroy cashight-v2-gke now']]) {
      const result = run(teardown, args);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`"${PHRASE}"`);
    }
    expect(recorded()).toEqual([]);
  });

  it('refuses while dns_live is true, before changing anything', () => {
    stubTeardown({ dnsLive: 'true' });
    const result = run(teardown, [PHRASE], { POLL_SECONDS: '0' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('dns_live');
    expect(terraformCalls().some((l) => / (plan|apply|destroy)( |$)/.test(l))).toBe(false);
    expect(recorded().some((l) => l.startsWith('kubectl') && l.includes('delete'))).toBe(false);
  });

  it('removes the load balancer, waits for its leftovers, lifts protection, then destroys terraform/v2-gke only', () => {
    stubTeardown();
    const result = run(teardown, [PHRASE], { POLL_SECONDS: '0' });
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    const log = recorded();
    const at = (predicate: (l: string) => boolean) => log.findIndex(predicate);
    const steps = [
      at((l) => l.startsWith('terraform') && l.includes('output -raw dns_live')),
      at((l) => l.startsWith('kubectl') && l.includes('delete') && l.includes('gateways.gateway.networking.k8s.io')),
      at((l) => l.startsWith('gcloud') && l.includes('compute addresses describe cashight-v2-gke-api')),
      at((l) => l.startsWith('gcloud') && l.includes('compute network-endpoint-groups list')),
      at((l) => l.startsWith('terraform') && l.includes(' plan ') && l.includes('-var deletion_protection=false') && !l.includes('-destroy')),
      at((l) => l.startsWith('terraform') && l.includes(' plan ') && l.includes('-destroy')),
    ];
    expect(steps.every((i) => i >= 0)).toBe(true);
    expect([...steps].sort((a, b) => a - b)).toEqual(steps);
    // Both plans are applied from their files.
    expect(terraformCalls().filter((l) => / apply /.test(l))).toHaveLength(2);
    // Only terraform/v2-gke: the data root and the workers are never touched.
    expect(terraformCalls().every((l) => /-chdir=terraform\/v2-gke( |$)/.test(l))).toBe(true);
    expect(log.some((l) => l.includes('v2-gke-data') || l.includes('v2-workers'))).toBe(false);
    // The shared project stays.
    expect(log.some((l) => l.startsWith('gcloud') && l.includes('projects delete'))).toBe(false);
  });

  it('stops before the destroy while the static IP is still in use', () => {
    stubTeardown({ addressStatus: 'IN_USE' });
    const result = run(teardown, [PHRASE], { POLL_SECONDS: '0', LB_TIMEOUT_SECONDS: '0' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('cashight-v2-gke-api');
    expect(destroyed()).toBe(false);
  });

  it('stops before the destroy while the API network endpoint groups remain', () => {
    stubTeardown({ negs: 'k8s1-0123abcd-cashight-cashight-api-8080-0123abcd' });
    const result = run(teardown, [PHRASE], { POLL_SECONDS: '0', LB_TIMEOUT_SECONDS: '0' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('k8s1-0123abcd-cashight-cashight-api-8080-0123abcd');
    expect(destroyed()).toBe(false);
  });

  it('skips the in-cluster cleanup when the cluster is unreachable, and still checks for leftovers', () => {
    stubTeardown({ clusterReachable: false });
    const result = run(teardown, [PHRASE], { POLL_SECONDS: '0' });
    expect(result.status).toBe(0);
    const log = recorded();
    expect(log.some((l) => l.startsWith('kubectl') && l.includes('delete'))).toBe(false);
    expect(log.some((l) => l.includes('compute addresses describe'))).toBe(true);
    expect(destroyed()).toBe(true);
  });
});

describe('v2-workers/deploy-workers.sh', () => {
  const FUNCTIONS = ['cashight-gcp-parser-worker', 'cashight-gcp-invoice-parser-worker'];

  function bundles() {
    const dist = path.join(dir, 'dist');
    for (const bundle of ['parser-worker', 'invoice-parser-worker']) {
      mkdirSync(path.join(dist, bundle), { recursive: true });
      writeFileSync(path.join(dist, bundle, 'index.js'), 'exports.handler = async () => {};');
      writeFileSync(path.join(dist, bundle, 'pdf.worker.mjs'), '');
    }
    return dist;
  }

  function stubAws() {
    stub(
      'aws',
      `case "$*" in
  *"get-alias"*) echo 3 ;;
  *"update-function-code"*) echo 4 ;;
esac
exit 0`,
    );
  }

  it('deploys and moves the live alias of exactly the two cashight-gcp functions', () => {
    stubAws();
    const state = path.join(dir, 'state');
    const result = run(deployWorkers, [bundles(), state]);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    const lambdaCalls = recorded().filter((l) => l.startsWith('aws lambda'));
    expect(lambdaCalls.length).toBeGreaterThan(0);
    const targets = lambdaCalls.map((l) => /--function-name (\S+)/.exec(l)?.[1]);
    expect(new Set(targets)).toEqual(new Set(FUNCTIONS));
    for (const fn of FUNCTIONS) {
      expect(lambdaCalls.some((l) => l.includes('update-alias') && l.includes(fn) && l.includes('--function-version 4'))).toBe(true);
    }
    // The prior live versions are recorded first, for a rollback.
    expect(readFileSync(state, 'utf8')).toBe(FUNCTIONS.map((fn) => `${fn}=3\n`).join(''));
  });

  it('refuses before any AWS call when a bundle lacks the pdfjs worker file', () => {
    stubAws();
    const dist = bundles();
    rmSync(path.join(dist, 'parser-worker', 'pdf.worker.mjs'));
    const result = run(deployWorkers, [dist, path.join(dir, 'state')]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('pdf.worker.mjs');
    expect(recorded()).toEqual([]);
  });
});
