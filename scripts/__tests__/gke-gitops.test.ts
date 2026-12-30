import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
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

// ── The branch `deploy` ──────────────────────────────────────────────────────
// Against a real bare repository: what matters is what Git ends up with.

describe('the deploy branch', { timeout: 30_000 }, () => {
  const LIVE = 'cashight-gke';
  const OTHER = 'cashight-gke-2';
  const SHA = 'c'.repeat(40);
  const manifest = (marker = 'one', image = `registry.example/cashight-backend@sha256:${'d'.repeat(64)}`) =>
    `apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: ${marker}\nspec:\n  template:\n    spec:\n      containers:\n        - image: ${image}\n          name: app\n`;

  let repo: string;
  let remote: string;

  const gitEnv = { GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' };
  function git(cwd: string, ...args: string[]) {
    const result = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, HOME: dir, ...gitEnv } });
    if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.trim();
  }
  const head = () => git(remote, 'for-each-ref', '--format=%(objectname)', 'refs/heads/deploy');
  const files = () => git(remote, 'ls-tree', '-r', '--name-only', 'deploy').split('\n');
  const content = (cluster: string) => `${git(remote, 'show', `deploy:clusters/${cluster}/manifests.yaml`)}\n`;
  const count = () => Number(git(remote, 'rev-list', '--count', 'deploy'));

  function script(name: string, args: string[], env: Record<string, string> = {}) {
    return spawnSync('bash', [`scripts/gke/${name}`, ...args], {
      cwd: repo,
      encoding: 'utf8',
      env: { ...process.env, PATH: `${path.join(dir, 'bin')}:${process.env.PATH}`, CALLS: calls, HOME: dir, GIT_CONFIG_NOSYSTEM: '1', ...env },
    });
  }
  const branch = (...args: string[]) => script('deploy-branch.sh', args);
  function commit(cluster: string, body: string) {
    const file = path.join(dir, 'manifest.yaml');
    writeFileSync(file, body);
    return branch('commit', cluster, file, SHA);
  }

  beforeEach(() => {
    repo = path.join(dir, 'repo');
    remote = path.join(dir, 'remote.git');
    mkdirSync(repo);
    git(dir, 'init', '-q', '--bare', remote);
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'remote', 'add', 'origin', remote);
    cpSync(path.join(root, 'scripts/gke'), path.join(repo, 'scripts/gke'), { recursive: true });
    writeFileSync(path.join(repo, 'application.ts'), 'code');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'main');
  });

  it('is created by the first commit, with the manifest and no application code', () => {
    expect(branch('head').stdout).toBe('');
    const result = commit(LIVE, manifest());
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim()).toBe(head());
    expect(branch('head').stdout.trim()).toBe(head());
    expect(files()).toEqual([`clusters/${LIVE}/manifests.yaml`]);
    expect(content(LIVE)).toBe(manifest());
    expect(git(remote, 'log', '-1', '--format=%s|%an', 'deploy')).toBe(`release(${LIVE}): ${SHA.slice(0, 12)}|github-actions[bot]`);
  });

  it("names the workflow's run", () => {
    const file = path.join(dir, 'manifest.yaml');
    writeFileSync(file, manifest());
    const env = { GITHUB_SERVER_URL: 'https://github.example', GITHUB_REPOSITORY: 'o/r', GITHUB_RUN_ID: '42' };
    expect(script('deploy-branch.sh', ['commit', LIVE, file, SHA], env).status).toBe(0);
    expect(git(remote, 'log', '-1', '--format=%b', 'deploy')).toContain('https://github.example/o/r/actions/runs/42');
  });

  it('gets no commit when nothing changed', () => {
    commit(LIVE, manifest());
    const before = head();
    const result = commit(LIVE, manifest());
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim()).toBe(before);
    expect(count()).toBe(1);
  });

  // The other cluster may run on after its folder left main.
  it("keeps every other cluster's file", () => {
    commit(OTHER, manifest('other'));
    expect(commit(LIVE, manifest()).status).toBe(0);
    expect(files()).toEqual([`clusters/${OTHER}/manifests.yaml`, `clusters/${LIVE}/manifests.yaml`].sort());
    expect(content(OTHER)).toBe(manifest('other'));
  });

  it('goes back by adding a commit', () => {
    const first = commit(LIVE, manifest('one')).stdout.trim();
    commit(LIVE, manifest('two'));
    const second = commit(OTHER, manifest('other')).stdout.trim();
    const result = branch('revert', first);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim()).toBe(head());
    expect(content(LIVE)).toBe(manifest('one'));
    expect(files()).toEqual([`clusters/${LIVE}/manifests.yaml`]);
    expect(count()).toBe(4);
    expect(git(remote, 'rev-parse', 'deploy^')).toBe(second);
  });

  it('is written and reverted from a shallow checkout, as in GitHub Actions', () => {
    git(repo, 'push', '-q', 'origin', 'main');
    const first = commit(LIVE, manifest('one')).stdout.trim();
    commit(LIVE, manifest('two'));
    const full = repo;
    repo = path.join(dir, 'shallow');
    git(dir, 'clone', '-q', '--depth', '1', '--branch', 'main', `file://${remote}`, repo);
    expect(git(repo, 'rev-parse', '--is-shallow-repository')).toBe('true');
    expect(commit(LIVE, manifest('three')).status).toBe(0);
    const result = branch('revert', first);
    repo = full;
    expect(result.status, result.stderr).toBe(0);
    expect(content(LIVE)).toBe(manifest('one'));
    expect(count()).toBe(4);
  });

  // A release that failed before it committed: the last good one stays.
  it('is left alone by a revert to where it already is', () => {
    const only = commit(LIVE, manifest()).stdout.trim();
    const result = branch('revert', only);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim()).toBe(only);
    expect(count()).toBe(1);
  });

  it('is not reverted to a commit it never held', () => {
    commit(LIVE, manifest());
    const before = head();
    expect(branch('revert', git(repo, 'rev-parse', 'main')).status).toBe(1);
    expect(branch('revert', 'e'.repeat(40)).status).toBe(1);
    expect(head()).toBe(before);
  });

  it('is never forced: a rejected push fails', () => {
    commit(LIVE, manifest());
    const before = head();
    const hook = path.join(remote, 'hooks/pre-receive');
    writeFileSync(hook, '#!/bin/sh\nexit 1\n');
    chmodSync(hook, 0o755);
    const result = commit(LIVE, manifest('two'));
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(head()).toBe(before);
    expect(readFileSync(path.join(root, 'scripts/gke/deploy-branch.sh'), 'utf8')).not.toMatch(/--force|push.* -f|"\+/);
  });

  it('is not taken for missing when the remote cannot be reached', () => {
    const result = script('deploy-branch.sh', ['head'], { DEPLOY_REMOTE: path.join(dir, 'nowhere.git') });
    expect(result.status).not.toBe(0);
  });

  it('signs in with GITHUB_TOKEN, which nothing else needs to hold', async () => {
    const seen: (string | undefined)[] = [];
    const server = createServer((request, response) => {
      seen.push(request.headers.authorization);
      response.writeHead(request.headers.authorization ? 403 : 401, { 'WWW-Authenticate': 'Basic realm="git"' }).end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}/r.git`;
    const child = spawn('bash', ['scripts/gke/deploy-branch.sh', 'head'], {
      cwd: repo,
      stdio: 'ignore',
      env: { ...process.env, HOME: dir, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', DEPLOY_REMOTE: address, GITHUB_TOKEN: 'made-up' },
    });
    const status = await new Promise((resolve) => child.on('close', resolve));
    server.close();
    expect(status).not.toBe(0);
    expect(seen).toContain(`Basic ${Buffer.from('x-access-token:made-up').toString('base64')}`);
  });

  it.each([
    ['is empty', ''],
    ['still has a value of the base', manifest('set-by-cluster')],
    ['has no image', 'kind: ConfigMap\n'],
    ['has an image without a digest', manifest('one', 'cashight-backend:latest')],
    ['has one pinned image and one that is not', `${manifest()}---\n${manifest('two', 'busybox')}`],
    ['holds a Secret', `${manifest()}---\nkind: Secret\n`],
  ])('refuses a manifest that %s', (_case, body) => {
    expect(commit(LIVE, body).status).toBe(1);
    expect(head()).toBe('');
  });

  it.each([[[]], [['push']], [['commit', LIVE]], [['commit', '../x', 'manifest.yaml', SHA]], [['commit', LIVE, 'missing.yaml', SHA]], [['revert']], [['revert', 'main']]])(
    'refuses the arguments %j',
    (args) => {
      expect(branch(...args).status).toBe(1);
      expect(head()).toBe('');
    },
  );

  describe('release-clusters.sh publish', () => {
    const publish = (env: Record<string, string> = {}) => script('release-clusters.sh', ['publish', path.join(dir, 'work')], { SHA, POLL_SECONDS: '0', ...env });
    // LIVE is handled last: the folders are in the order `cashight-gke-2/`, `cashight-gke/`.
    const onPush = (body: string) => {
      const hook = path.join(remote, 'hooks/pre-receive');
      writeFileSync(hook, `#!/bin/sh\nread old new ref\n${body}\n`);
      chmodSync(hook, 0o755);
    };
    const refuseLive = `case "$(git log -1 --format=%s "$new")" in "release(${LIVE}):"*) exit 1 ;; esac`;
    beforeEach(() => {
      for (const name of [LIVE, OTHER]) mkdirSync(path.join(repo, 'deploy/gke/clusters', name), { recursive: true });
      for (const name of [LIVE, OTHER]) writeFileSync(path.join(dir, `${name}.yaml`), manifest(name));
      stub('kubectl', `[ "$1" = kustomize ] && cat "${dir}/$(basename "$2").yaml"`);
    });

    it('records what every cluster runs, without touching a cluster', () => {
      const result = publish();
      expect(result.status, result.stderr).toBe(0);
      expect(content(LIVE)).toBe(manifest(LIVE));
      expect(content(OTHER)).toBe(manifest(OTHER));
      expect(recorded().every((l) => l.startsWith('kubectl kustomize '))).toBe(true);
    });

    it('records none when one cannot be rendered', () => {
      rmSync(path.join(dir, `${LIVE}.yaml`));
      expect(publish().status).not.toBe(0);
      expect(head()).toBe('');
    });

    it('records none when one is refused', () => {
      writeFileSync(path.join(dir, `${LIVE}.yaml`), manifest('new', 'busybox'));
      expect(publish().status).not.toBe(0);
      expect(head()).toBe('');
    });

    it('takes back the first when the second cannot be pushed', () => {
      publish();
      const before = count();
      for (const name of [LIVE, OTHER]) writeFileSync(path.join(dir, `${name}.yaml`), manifest(`new-${name}`));
      onPush(refuseLive);
      const result = publish();
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain(`${LIVE} was not recorded`);
      expect([content(LIVE), content(OTHER)]).toEqual([manifest(LIVE), manifest(OTHER)]);
      expect(count()).toBe(before + 2); // the first cluster's commit, and its undoing
    });

    it.each([
      ['there is nothing to go back to', false, refuseLive],
      ['going back fails too', true, `${refuseLive}\ncase "$(git log -1 --format=%s "$new")" in revert*) exit 1 ;; esac`],
    ])('says that the branch names a release that is not running when %s', (_case, earlier, hook) => {
      if (earlier) publish();
      for (const name of [LIVE, OTHER]) writeFileSync(path.join(dir, `${name}.yaml`), manifest(`new-${name}`));
      onPush(hook);
      const result = publish();
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('deploy still names');
    });

    it('tries again before it fails a healthy release', () => {
      onPush(`[ -f "${dir}/failed-once" ] || { : > "${dir}/failed-once"; exit 1; }`);
      const result = publish();
      expect(result.status, result.stderr).toBe(0);
      expect(files()).toHaveLength(2);
      expect(count()).toBe(2);
    });

    it('needs the commit it records', () => {
      expect(publish({ SHA: '' }).status).not.toBe(0);
      expect(head()).toBe('');
    });
  });

  // A push to `deploy` must start no workflow, above all no release.
  describe('check-release-triggers.sh', () => {
    const check = (on: string) => {
      cpSync(path.join(root, '.github/workflows'), path.join(repo, '.github/workflows'), { recursive: true });
      writeFileSync(path.join(repo, '.github/workflows/extra.yaml'), `name: Extra\n${on}\njobs: {}\n`);
      return script('check-release-triggers.sh', []);
    };

    it.each([
      ['on:\n  pull_request:'],
      ['on: workflow_dispatch'],
      ['on: [pull_request, workflow_dispatch]'],
      ['on:\n  push:\n    branches: [docs]'],
      ['on:\n  push:\n    tags: [v1]'],
      ['on:\n  push:\n    branches-ignore: [main, deploy]'],
    ])('accepts %j', (on) => {
      const result = check(on);
      expect(result.status, result.stderr).toBe(0);
    });

    it.each([
      ['on:\n  push:\n    branches: [deploy]'],
      ["on:\n  push:\n    branches: ['**']"],
      ['on:\n  push:'],
      ['on: push'],
      ['on: [push, pull_request]'],
      ["on:\n  push:\n    paths: ['clusters/**']"],
      ['on:\n  push:\n    branches-ignore: [main]'],
    ])('refuses %j', (on) => {
      const result = check(on);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('extra.yaml');
    });
  });
});
