import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// The scripts in scripts/gke that .github/workflows/gke-release.yaml runs.
// They run with stub CLIs first on PATH; each stub appends "<tool> <args>"
// to $CALLS so the tests can assert what ran, and in which order.
const root = path.resolve(__dirname, '../..');
const scripts = {
  waitRevision: path.join(root, 'scripts/gke/wait-revision.sh'),
  rollback: path.join(root, 'scripts/gke/rollback.sh'),
  versionRelease: path.join(root, 'scripts/gke/version-release.sh'),
  mintToken: path.join(root, 'scripts/gke/mint-smoke-token.sh'),
};

const PARSER = 'cashight-gcp-parser-worker';
const INVOICE = 'cashight-gcp-invoice-parser-worker';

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
  dir = mkdtempSync(path.join(tmpdir(), 'gke-release-scripts-'));
  mkdirSync(path.join(dir, 'bin'));
  calls = path.join(dir, 'calls.log');
  writeFileSync(calls, '');
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

// ── wait-revision.sh ─────────────────────────────────────────────────────────

describe('wait-revision.sh', () => {
  it('keeps polling until /health reports the new revision', () => {
    const counter = path.join(dir, 'count');
    writeFileSync(counter, '0');
    stub(
      'curl',
      `n=$(cat "${counter}"); echo $((n + 1)) > "${counter}"
if [ "$n" -lt 2 ]; then echo '{"status":"ok","revision":"old1234"}'; else echo '{"status":"ok","revision":"new5678"}'; fi`,
    );
    const result = run(scripts.waitRevision, ['https://api.example.test', 'new5678', '30']);
    expect(result.status).toBe(0);
    expect(recorded().filter((l) => l.startsWith('curl')).length).toBe(3);
    expect(recorded()[0]).toContain('https://api.example.test/health');
  });

  // A route change reaches Google's front ends one by one: one answer from the
  // new revision can be followed by a 404 from a front end still on the old
  // route (GKE release 50085734220).
  it('with STABLE_CHECKS, needs that many answers in a row from the new revision', () => {
    const counter = path.join(dir, 'count');
    writeFileSync(counter, '0');
    stub(
      'curl',
      `n=$(cat "${counter}"); echo $((n + 1)) > "${counter}"
if [ "$n" -eq 1 ]; then echo 'not found'; else echo '{"status":"ok","revision":"new5678"}'; fi`,
    );
    const result = run(scripts.waitRevision, ['https://api.example.test', 'new5678', '30'], {
      STABLE_CHECKS: '3',
    });
    expect(result.status).toBe(0);
    // new, 404 (streak reset), new, new, new
    expect(recorded().filter((l) => l.startsWith('curl')).length).toBe(5);
  });

  it('fails when the new revision never answers STABLE_CHECKS times in a row', () => {
    const counter = path.join(dir, 'count');
    writeFileSync(counter, '0');
    stub(
      'curl',
      `n=$(cat "${counter}"); echo $((n + 1)) > "${counter}"
if [ $((n % 2)) -eq 0 ]; then echo '{"status":"ok","revision":"new5678"}'; else echo 'not found'; fi`,
    );
    const result = run(scripts.waitRevision, ['https://api.example.test', 'new5678', '1'], {
      STABLE_CHECKS: '2',
    });
    expect(result.status).toBe(1);
  });

  it('fails with the last revision seen when the new one never answers', () => {
    stub('curl', `echo '{"status":"ok","revision":"old1234"}'`);
    const result = run(scripts.waitRevision, ['https://api.example.test', 'new5678', '1']);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('last revision seen: old1234');
  });

  it('connects to CONNECT_TO while keeping the API hostname', () => {
    stub('curl', `echo '{"status":"ok","revision":"new5678"}'`);
    const result = run(scripts.waitRevision, ['https://api.example.test', 'new5678', '5'], {
      CONNECT_TO: 'k8s-cashight-1.elb.example',
    });
    expect(result.status).toBe(0);
    expect(recorded()[0]).toContain('--connect-to api.example.test:443:k8s-cashight-1.elb.example:443');
    expect(recorded()[0]).toContain('https://api.example.test/health');
  });

  it('rejects a malformed expected hash', () => {
    stub('curl', 'exit 0');
    const result = run(scripts.waitRevision, ['https://api.example.test', 'NOT A HASH']);
    expect(result.status).toBe(1);
    expect(recorded()).toEqual([]);
  });
});

// ── rollback.sh ──────────────────────────────────────────────────────────────

describe('rollback.sh', () => {
  const updates = () => recorded().filter((l) => l.includes('update-alias'));
  function restore(state: string | null) {
    const file = path.join(dir, 'state');
    if (state !== null) writeFileSync(file, state);
    return run(scripts.rollback, [file]);
  }

  it('restores every recorded alias, touches no cluster, and fails', () => {
    stub('aws', 'exit 0');
    stub('kubectl', 'exit 0');
    expect(restore(`${PARSER}=7\n${INVOICE}=3\n`).status).toBe(1);
    expect(recorded()).toEqual([
      expect.stringContaining(`update-alias --function-name ${PARSER} --name live --function-version 7`),
      expect.stringContaining(`update-alias --function-name ${INVOICE} --name live --function-version 3`),
    ]);
  });

  it.each([['none was recorded', ''], ['nothing was recorded at all', null]])('restores no alias when %s, and still fails', (_case, state) => {
    stub('aws', 'exit 0');
    expect(restore(state).status).toBe(1);
    expect(updates()).toEqual([]);
  });

  it('keeps going when one alias cannot be restored, and still fails', () => {
    stub('aws', `case "$*" in *${PARSER}*) exit 1 ;; esac`);
    const result = restore(`${PARSER}=7\n${INVOICE}=3\n`);
    expect(result.status).toBe(1);
    expect(updates()).toHaveLength(2);
    expect(result.stdout).toContain(`could not restore ${PARSER}`);
  });
});

// ── mint-smoke-token.sh ──────────────────────────────────────────────────────

describe('mint-smoke-token.sh', () => {
  const env = {
    COGNITO_USER_POOL_ID: 'ap-southeast-1_stub',
    COGNITO_SMOKE_CLIENT_ID: 'smokeclient',
    COGNITO_HOSTED_UI_DOMAIN: 'https://auth.example.test',
  };

  it('prints the access token and never the client secret', () => {
    stub('aws', 'echo stub-secret');
    stub('curl', `echo '{"access_token":"stub-token"}'`);
    const result = run(scripts.mintToken, [], env);
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe('stub-token');
    expect(`${result.stdout}${result.stderr}`).not.toContain('stub-secret');
    expect(recorded()).toContainEqual(expect.stringContaining('https://auth.example.test/oauth2/token'));
    expect(recorded()).toContainEqual(expect.stringContaining('ssm get-parameter --name /cashight/prod/smoke-client-secret'));
  });

  it('exits 1 with the OAuth error code and no token', () => {
    stub('aws', 'echo stub-secret');
    stub('curl', `echo '{"error":"invalid_client"}'`);
    const result = run(scripts.mintToken, [], env);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('invalid_client');
    expect(result.stderr).not.toContain('stub-secret');
  });

  it('falls back to gh variable get for unset values', () => {
    stub('aws', 'echo stub-secret');
    stub('curl', `echo '{"access_token":"stub-token"}'`);
    stub('gh', 'echo "https://from-gh.example.test"');
    const result = run(scripts.mintToken, [], { ...env, COGNITO_HOSTED_UI_DOMAIN: '' });
    expect(result.status).toBe(0);
    expect(recorded()).toContainEqual('gh variable get COGNITO_HOSTED_UI_DOMAIN');
  });
});

// ── version-release.sh ───────────────────────────────────────────────────────

// kustomize, yq and kubeconform are slow on a busy CI runner.
describe('version-release.sh', { timeout: 30_000 }, () => {
  const SHA = 'ab'.repeat(20);

  function overlayCopy() {
    const overlay = path.join(dir, 'overlay');
    spawnSync('cp', ['-R', path.join(root, 'deploy/gke'), overlay]);
    return overlay;
  }

  // Releases edit the base; what a cluster gets is rendered from its folder.
  const base = (overlay: string) => path.join(overlay, 'base');
  const cluster = (overlay: string) => path.join(overlay, 'clusters', readdirSync(path.join(overlay, 'clusters'))[0]);

  function render(overlay: string) {
    const out = spawnSync('bash', ['-c', `kubectl kustomize "${overlay}" | yq -o=json -I=0 '.' | jq -s '.'`], {
      encoding: 'utf8',
    });
    expect(out.status).toBe(0);
    return JSON.parse(out.stdout) as {
      kind: string;
      metadata: { name: string };
      spec?: { template: { metadata: { annotations: Record<string, string> }; spec: { containers: { envFrom: { configMapRef: { name: string } }[] }[] } } };
    }[];
  }

  it('names the ConfigMap after the commit and points the Deployment at it, so going back restores the old config', () => {
    const overlay = overlayCopy();
    const result = run(scripts.versionRelease, [base(overlay), SHA]);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);

    const docs = render(cluster(overlay));
    const configMaps = docs.filter((d) => d.kind === 'ConfigMap').map((d) => d.metadata.name);
    expect(configMaps).toEqual([`cashight-env-${SHA.slice(0, 12)}`]);
    const deployment = docs.find((d) => d.kind === 'Deployment')!;
    expect(deployment.spec!.template.spec.containers[0].envFrom[0].configMapRef.name).toBe(`cashight-env-${SHA.slice(0, 12)}`);
    expect(deployment.spec!.template.metadata.annotations['cashight.nghuy.link/app-version']).toBe(SHA);
  });

  // The check needs kubeconform, which the unit-test job does not install; the
  // "YAML and Kubernetes manifests" CI job runs the same check with it.
  const hasKubeconform = spawnSync('kubeconform', ['-v']).status === 0;

  it.skipIf(!hasKubeconform)('leaves an overlay the manifest check still accepts', () => {
    const overlay = overlayCopy();
    expect(run(scripts.versionRelease, [base(overlay), SHA]).status).toBe(0);
    const check = spawnSync('bash', [path.join(root, 'scripts/gke/check-manifests.sh')], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, OVERLAY: cluster(overlay) },
    });
    expect(check.stderr).not.toContain('FAIL');
    expect(check.status).toBe(0);
  });

  it('refuses a malformed commit SHA without touching the overlay', () => {
    const overlay = overlayCopy();
    const before = readFileSync(path.join(base(overlay), 'env.yaml'), 'utf8');
    const result = run(scripts.versionRelease, [base(overlay), 'not-a-sha']);
    expect(result.status).toBe(1);
    expect(readFileSync(path.join(base(overlay), 'env.yaml'), 'utf8')).toBe(before);
  });
});
