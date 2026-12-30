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
    // Autopilot can refuse such a pod below 0.5 CPU.
    [
      'a pod that avoids its own kind',
      [{ kind: 'Job', metadata: { name: 'init' }, spec: { template: { spec: { affinity: { podAntiAffinity: {} }, containers: [{ name: 'c', resources: sized }] } } } }],
      'init',
    ],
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

describe('wait-argocd.sh', () => {
  const NEW = 'b'.repeat(40);
  const OLD = 'a'.repeat(40);

  interface Status {
    revision?: string;
    sync?: string;
    health?: string;
    phase?: string;
    /** The commit the last operation worked on. */
    operationOn?: string;
    message?: string;
  }
  const app = ({ revision = NEW, sync = 'Synced', health = 'Healthy', phase, operationOn = revision, message }: Status = {}) =>
    JSON.stringify({
      status: {
        sync: { status: sync, revision },
        health: { status: health },
        ...(phase ? { operationState: { phase, message, syncResult: { revision: operationOn } } } : {}),
      },
    });

  /** Each answer in turn, the last one forever. `null` is a failed call. */
  function answers(...list: (string | null)[]) {
    list.forEach((body, i) => body !== null && writeFileSync(path.join(dir, `answer-${i + 1}`), body));
    stub(
      'kubectl',
      `n=$(grep -c '^kubectl ' "$CALLS"); [ "$n" -le ${list.length} ] || n=${list.length}
cat "${dir}/answer-$n" 2>/dev/null || { echo "connection refused" >&2; exit 1; }`,
    );
  }
  const wait = (timeout = '20', commit = NEW) => run('wait-argocd.sh', [commit, timeout], { POLL_SECONDS: '0' });

  it.each([['Succeeded'], [undefined]])('passes once the commit is applied and healthy (last operation: %s)', (phase) => {
    answers(app({ phase }));
    const result = wait();
    expect(result.status, result.stderr).toBe(0);
    expect(recorded()).toEqual(['kubectl get applications.argoproj.io cashight -n argocd -o json --request-timeout=15s']);
  });

  it('is not fooled by the previous commit being healthy', () => {
    answers(app({ revision: OLD, phase: 'Succeeded' }), app({ revision: OLD, phase: 'Succeeded' }), app({ phase: 'Succeeded' }));
    const result = wait();
    expect(result.status, result.stderr).toBe(0);
    expect(recorded()).toHaveLength(3);
  });

  it('waits through a sync, a rollout and a failed call', () => {
    answers(app({ sync: 'OutOfSync' }), null, app({ phase: 'Running' }), app({ health: 'Progressing', phase: 'Succeeded' }), app({ phase: 'Succeeded' }));
    const result = wait();
    expect(result.status, result.stderr).toBe(0);
    expect(recorded()).toHaveLength(5);
  });

  it.each(['Failed', 'Error'])('stops at once when applying the commit ended as %s', (phase) => {
    answers(app({ sync: 'OutOfSync', phase, message: 'gateway is forbidden' }));
    const result = wait();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('gateway is forbidden');
    expect(recorded()).toHaveLength(1);
  });

  it('does not blame the commit for an older failure', () => {
    answers(app({ sync: 'OutOfSync', phase: 'Failed', operationOn: OLD, message: 'old news' }), app({ phase: 'Succeeded' }));
    const result = wait();
    expect(result.status, result.stderr).toBe(0);
  });

  // A revert to what is already running starts no new operation.
  it.each(['Failed', 'Error'])('passes on a reverted commit whose predecessor ended as %s', (phase) => {
    answers(app({ phase, operationOn: OLD, message: 'old news' }));
    const result = wait('0');
    expect(result.status, result.stderr).toBe(0);
  });

  it('keeps waiting while an operation on another commit still runs', () => {
    answers(app({ phase: 'Running', operationOn: OLD }));
    expect(wait('0').status).toBe(1);
  });

  it('reads the answer when kubectl also prints a warning', () => {
    writeFileSync(path.join(dir, 'answer'), app({ phase: 'Succeeded' }));
    stub('kubectl', `echo "W1230 a warning" >&2; cat "${path.join(dir, 'answer')}"`);
    const result = wait('0');
    expect(result.status, result.stderr).toBe(0);
  });

  it('says what it saw last when time runs out', () => {
    answers(app({ revision: OLD, health: 'Degraded' }));
    const result = wait('0');
    expect(result.status).toBe(1);
    for (const seen of [OLD, 'Synced', 'Degraded']) expect(result.stderr).toContain(seen);
  });

  it('fails when Argo CD never answers', () => {
    answers(null);
    const result = wait('0');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('connection refused');
  });

  it.each([[[]], [['main']], [['b'.repeat(39)]], [[NEW, 'soon']], [[NEW, '1', 'x']]])('refuses the arguments %j', (args) => {
    answers(app());
    expect(run('wait-argocd.sh', args).status).toBe(1);
    expect(recorded()).toEqual([]);
  });
});
