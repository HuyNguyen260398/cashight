import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// The scripts that release through Git and Argo CD, with stub CLIs first on
// PATH. Every stub appends "<tool> <args>" to $CALLS.
const root = path.resolve(__dirname, '../..');

let dir: string;
let calls: string;

function stub(name: string, body: string) {
  const file = path.join(dir, 'bin', name);
  writeFileSync(file, `#!/usr/bin/env bash\necho "${name} $*" >> "$CALLS"\n${body}\n`);
  chmodSync(file, 0o755);
}

function run(name: string, args: string[] = [], env: Record<string, string> = {}) {
  return spawnSync('bash', [path.join(root, 'scripts/gke', name), ...args], {
    cwd: root,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${path.join(dir, 'bin')}:${process.env.PATH}`,
      CALLS: calls,
      // Never the real ones.
      HOME: dir,
      KUBECONFIG: path.join(dir, 'kubeconfig'),
      ...env,
    },
  });
}

const recorded = () => readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean);

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'gke-gitops-'));
  mkdirSync(path.join(dir, 'bin'));
  calls = path.join(dir, 'calls.log');
  writeFileSync(calls, '');
  // No test may reach a real cloud, cluster or chart by leaving one out.
  for (const cli of ['terraform', 'gcloud', 'kubectl', 'aws', 'gh', 'curl', 'helm']) stub(cli, 'exit 1');
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('check-argocd.sh', { timeout: 30_000 }, () => {
  const sized = { requests: { cpu: '50m', memory: '64Mi' } };
  const deployment = (containers: unknown[], initContainers?: unknown[]) => ({
    kind: 'Deployment',
    metadata: { name: 'server' },
    spec: { template: { spec: { containers, ...(initContainers ? { initContainers } : {}) } } },
  });
  const reader = { kind: 'ClusterRole', metadata: { name: 'reader' }, rules: [{ apiGroups: ['*'], resources: ['*'], verbs: ['get', 'list', 'watch'] }] };
  const binding = (role: string) => ({ kind: 'ClusterRoleBinding', metadata: { name: 'bind' }, roleRef: { kind: 'ClusterRole', name: role } });
  const good = [
    deployment([{ name: 'server', resources: sized }], [{ name: 'copy', resources: sized }]),
    reader,
    binding('reader'),
    { kind: 'Service', metadata: { name: 'server' }, spec: { ports: [] } },
  ];

  function check(objects: unknown[]) {
    writeFileSync(path.join(dir, 'chart.yaml'), objects.map((o) => `---\n${JSON.stringify(o)}\n`).join(''));
    stub('helm', `cat "${path.join(dir, 'chart.yaml')}"`);
    return run('check-argocd.sh');
  }

  it('renders the chart Terraform installs, with the same values', () => {
    const result = check(good);
    expect(result.status, result.stderr).toBe(0);
    const version = readFileSync(path.join(root, 'terraform/cluster/argocd.tf'), 'utf8').match(/argocd_chart_version\s*=\s*"([^"]+)"/)![1];
    expect(recorded()).toEqual([expect.stringContaining(`--version ${version} `)]);
    expect(recorded()[0]).toContain('terraform/cluster/argocd-values.yaml');
  });

  it.each<[string, unknown[], string]>([
    ['a container without a size', [deployment([{ name: 'server' }])], 'server'],
    ['a container without a memory size', [deployment([{ name: 'server', resources: { requests: { cpu: '50m' } } }])], 'server'],
    ['an init container without a size', [deployment([{ name: 'server', resources: sized }], [{ name: 'copy' }])], 'copy'],
    ['a role that writes to the whole cluster', [{ ...reader, rules: [{ apiGroups: ['*'], resources: ['*'], verbs: ['*'] }] }], 'reader'],
    ['a binding to a role from elsewhere', [binding('cluster-admin')], 'cluster-admin'],
    ['a public service', [{ kind: 'Service', metadata: { name: 'ui' }, spec: { type: 'LoadBalancer' } }], 'ui'],
    ['an Ingress', [{ kind: 'Ingress', metadata: { name: 'ui' }, spec: {} }], 'ui'],
  ])('fails on %s', (_case, bad, name) => {
    const result = check([...good, ...bad]);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(new RegExp(`^FAIL: .*${name}`, 'm'));
  });

  it('fails when the chart renders nothing or not at all', () => {
    expect(check([]).status).toBe(1);
    stub('helm', 'exit 1');
    expect(run('check-argocd.sh').status).toBe(1);
  });
});
