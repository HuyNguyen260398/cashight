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
  for (const cli of ['terraform', 'gcloud', 'kubectl', 'aws', 'gh', 'curl', 'helm', 'dig', 'node']) stub(cli, 'exit 1');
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

  // The entry point, as terraform/cluster/charts/argocd-access makes it.
  const meta = (name: string) => ({ name, namespace: 'argocd' });
  const listener = { name: 'https', protocol: 'HTTPS', port: 443, allowedRoutes: { namespaces: { from: 'Same' } } };
  const gateway = (listeners: unknown[] = [listener]) => ({ kind: 'Gateway', metadata: meta('argocd'), spec: { listeners } });
  const route = (service = 'argocd-server') => ({ kind: 'HTTPRoute', metadata: meta('argocd'), spec: { rules: [{ backendRefs: [{ name: service, port: 443 }] }] } });
  const signIn = (service = 'argocd-server', iap: unknown = { enabled: true, clientID: 'id', oauth2ClientSecret: { name: 's' } }) => ({
    kind: 'GCPBackendPolicy',
    metadata: meta('argocd'),
    spec: { default: { iap }, targetRef: { kind: 'Service', name: service } },
  });
  const door = [gateway(), route(), signIn()];

  function check(objects: unknown[], access: unknown[] = door) {
    writeFileSync(path.join(dir, 'chart.yaml'), objects.map((o) => `---\n${JSON.stringify(o)}\n`).join(''));
    writeFileSync(path.join(dir, 'access.yaml'), access.map((o) => `---\n${JSON.stringify(o)}\n`).join(''));
    stub('helm', `case "$*" in *argocd-access*) cat "${path.join(dir, 'access.yaml')}" ;; *) cat "${path.join(dir, 'chart.yaml')}" ;; esac`);
    return run('check-argocd.sh');
  }

  it('renders the chart Terraform installs, with the same values', () => {
    const result = check(good);
    expect(result.status, result.stderr).toBe(0);
    const version = readFileSync(path.join(root, 'terraform/cluster/argocd.tf'), 'utf8').match(/argocd_chart_version\s*=\s*"([^"]+)"/)![1];
    expect(recorded()).toEqual([expect.stringContaining(`--version ${version} `), expect.stringContaining('terraform/cluster/charts/argocd-access')]);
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

  it.each<[string, unknown[], string]>([
    ['the sign-in is off', [gateway(), route(), signIn('argocd-server', { enabled: false, clientID: 'id', oauth2ClientSecret: { name: 's' } })], 'argocd-server'],
    ['the sign-in has no client', [gateway(), route(), signIn('argocd-server', { enabled: true, oauth2ClientSecret: { name: 's' } })], 'argocd-server'],
    ['the sign-in has no secret', [gateway(), route(), signIn('argocd-server', { enabled: true, clientID: 'id' })], 'argocd-server'],
    ['there is no sign-in', [gateway(), route()], 'argocd-server'],
    ['the sign-in guards another service', [gateway(), route(), signIn('argocd-redis')], 'argocd-server'],
    ['a second route has no sign-in', [...door, route('argocd-repo-server')], 'argocd-repo-server'],
    ['the sign-in is in another namespace', [gateway(), route(), { ...signIn(), metadata: { name: 'argocd', namespace: 'cashight' } }], 'argocd-server'],
    ['port 80 is open', [gateway([listener, { ...listener, name: 'http', protocol: 'HTTP', port: 80 }]), route(), signIn()], 'Gateway argocd'],
    ['other namespaces may add routes', [gateway([{ ...listener, allowedRoutes: { namespaces: { from: 'All' } } }]), route(), signIn()], 'Gateway argocd'],
    ['something else is public', [...door, { kind: 'Service', metadata: meta('extra'), spec: { type: 'LoadBalancer' } }], 'extra'],
    ['there is no route at all', [gateway(), signIn()], 'route'],
  ])('fails on the entry point when %s', (_case, access, name) => {
    const result = check(good, access);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(new RegExp(`^FAIL: .*${name}`, 'm'));
  });

  it('fails when the chart renders nothing or not at all', () => {
    expect(check(good, []).status).toBe(1);
    expect(check([]).status).toBe(1);
    stub('helm', 'exit 1');
    expect(run('check-argocd.sh').status).toBe(1);
  });
});

// The chart itself, rendered by the real helm, which CI's runners have.
describe.skipIf(spawnSync('helm', ['version']).status !== 0)('the chart argocd-access', { timeout: 30_000 }, () => {
  interface Rendered {
    kind: string;
    metadata: { name: string; namespace: string; annotations?: Record<string, string> };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    spec: any;
  }
  const values = ['hostname=argocd.example.com', 'addressName=addr', 'certificateMap=map', 'sslPolicy=tls', 'iap.clientId=client', 'iap.secretName=secret'];
  const render = (given = values) =>
    spawnSync('helm', ['template', 'argocd-access', 'terraform/cluster/charts/argocd-access', '--namespace', 'argocd', ...given.flatMap((v) => ['--set', v])], {
      cwd: root,
      encoding: 'utf8',
    });
  const parse = (yaml: string) =>
    spawnSync('yq', ['-N', '-o=json', '-I=0', '.'], { input: yaml, encoding: 'utf8' })
      .stdout.trim()
      .split('\n')
      .map((line) => JSON.parse(line));
  const objects = (): Rendered[] => {
    const result = render();
    expect(result.status, result.stderr).toBe(0);
    return parse(result.stdout).filter(Boolean);
  };
  const one = (kind: string) => {
    const found = objects().filter((o) => o.kind === kind);
    expect(found).toHaveLength(1);
    return found[0];
  };

  it('holds one of each, all in argocd', () => {
    const all = objects();
    expect(all.map((o) => o.kind).sort()).toEqual(['GCPBackendPolicy', 'GCPGatewayPolicy', 'Gateway', 'HTTPRoute', 'HealthCheckPolicy']);
    expect(all.every((o) => o.metadata.namespace === 'argocd')).toBe(true);
  });

  it('listens on 443 only, at its own address, with its certificate and TLS policy', () => {
    const { metadata, spec } = one('Gateway');
    expect(metadata.annotations).toEqual({ 'networking.gke.io/certmap': 'map' });
    expect(spec.addresses).toEqual([{ type: 'NamedAddress', value: 'addr' }]);
    expect(spec.listeners).toEqual([{ name: 'https', protocol: 'HTTPS', port: 443, allowedRoutes: { namespaces: { from: 'Same' } } }]);
    expect(one('GCPGatewayPolicy').spec).toEqual({
      default: { sslPolicy: 'tls' },
      targetRef: { group: 'gateway.networking.k8s.io', kind: 'Gateway', name: metadata.name },
    });
  });

  it('leads to argocd-server alone, behind the sign-in, and asks its health over HTTPS', () => {
    const route = one('HTTPRoute');
    expect(route.spec.hostnames).toEqual(['argocd.example.com']);
    expect(route.spec.rules).toEqual([{ backendRefs: [{ name: 'argocd-server', port: 443 }] }]);
    const target = { group: '', kind: 'Service', name: 'argocd-server' };
    expect(one('GCPBackendPolicy').spec).toEqual({
      default: { iap: { enabled: true, clientID: 'client', oauth2ClientSecret: { name: 'secret' } } },
      targetRef: target,
    });
    const health = one('HealthCheckPolicy').spec;
    expect(health.targetRef).toEqual(target);
    expect(health.default.config).toEqual({ type: 'HTTPS', httpsHealthCheck: { portSpecification: 'USE_SERVING_PORT', requestPath: '/healthz' } });
  });

  // Helm deletes in alphabetical order: the policy would go before the Gateway,
  // and Argo CD would be open until the load balancer is gone.
  it('leaves the sign-in in place when the entry point is closed', () => {
    expect(one('GCPBackendPolicy').metadata.annotations).toEqual({ 'helm.sh/resource-policy': 'keep' });
    expect(one('Gateway').metadata.annotations).not.toHaveProperty('helm.sh/resource-policy');
  });

  it.each(values)('is not rendered without %s', (missing) => {
    expect(render(values.filter((v) => v !== missing)).status).not.toBe(0);
  });

  it('gets the client secret without leaving it in the Terraform state', () => {
    const source = readFileSync(path.join(root, 'terraform/cluster/argocd_access.tf'), 'utf8');
    expect(source.match(/secret_data/g)).toHaveLength(1);
    expect(source).toMatch(/data_wo = \{\s*key = ephemeral\.google_secret_manager_secret_version\.argocd_iap_client\[0\]\.secret_data\s*\}/);
    expect(source).not.toMatch(/^data "google_secret_manager/m);
  });

  it('gets HTTPS from Argo CD, which knows its own name', () => {
    const [settings] = parse(readFileSync(path.join(root, 'terraform/cluster/argocd-values.yaml'), 'utf8'));
    expect(settings.server.service.servicePortHttpsAppProtocol).toBe('HTTPS');
    expect(settings.global.domain).toBe('argocd.cashight.nghuy.link');
  });
});

describe('check-argocd-access.sh', () => {
  interface Answer {
    status?: number;
    location?: string;
    fromIap?: boolean;
  }
  const google: Answer = { status: 302, location: 'https://accounts.google.com/o/oauth2/v2/auth?client_id=x', fromIap: true };
  const paths = ['/', '/healthz', '/api/version', '/api/v1/session'];

  /** What answers without a sign-in; null does not answer. Port 80 is closed unless `http` says so. */
  function site(answers: Record<string, Answer | null> = {}, http: 'closed' | 'open' = 'closed') {
    const cases = paths.map((p) => {
      const a = answers[p] === undefined ? google : answers[p];
      if (a === null) return `*"https://argocd.cashight.nghuy.link${p} "*) exit 7 ;;`;
      const headers = [`HTTP/2 ${a.status}`, ...(a.location ? [`location: ${a.location}`] : []), ...(a.fromIap ? ['x-goog-iap-generated-response: true'] : [])];
      return `*"https://argocd.cashight.nghuy.link${p} "*) printf '%s\\r\\n' ${headers.map((h) => `'${h}'`).join(' ')} '' ;;`;
    });
    stub('curl', `case "$* " in\n*" http://"*) ${http === 'open' ? 'echo "HTTP/1.1 301"; exit 0' : 'exit 7'} ;;\n${cases.join('\n')}\n*) exit 3 ;;\nesac`);
  }
  const access = (...args: string[]) => run('check-argocd-access.sh', args);

  it('passes when Google answers everything', () => {
    site({ '/api/v1/session': { status: 401, fromIap: true } });
    const result = access();
    expect(result.status, result.stderr).toBe(0);
    for (const p of paths) expect(recorded().some((l) => l.includes(`nghuy.link${p}`))).toBe(true);
    expect(recorded().find((l) => l.includes('/api/v1/session'))).toMatch(/-X POST .*--data/); // Google refuses a POST without a length
    expect(recorded().some((l) => /--location|-L\b|--insecure|-k\b/.test(l))).toBe(false);
  });

  it('goes to one address when given, keeping the name', () => {
    site();
    expect(access('192.0.2.7').status).toBe(0);
    const https = recorded().filter((l) => l.includes('https://'));
    expect(https.every((l) => l.includes('argocd.cashight.nghuy.link:443:192.0.2.7:443'))).toBe(true);
    expect(recorded().find((l) => l.includes(' http://'))).toContain('argocd.cashight.nghuy.link:80:192.0.2.7:80');
  });

  it.each<[string, Answer | null]>([
    ['Argo CD answers', { status: 200 }],
    ['something answers 200 in the name of Google', { status: 200, fromIap: true }],
    ['a redirect does not come from the sign-in', { ...google, fromIap: false }],
    ['a redirect leads elsewhere', { ...google, location: 'https://argocd.cashight.nghuy.link/applications' }],
    ['a redirect only looks like Google', { ...google, location: 'https://accounts.google.com.example/' }],
    ['a redirect leads nowhere', { status: 302, fromIap: true }],
    ['Argo CD itself refuses', { status: 401 }],
    ['the load balancer has no route', { status: 404 }],
    ['the backend is down', { status: 502 }],
    ['nothing answers', null],
  ])('fails when %s, on any one path', (_case, answer) => {
    for (const p of paths) {
      site({ [p]: answer });
      const result = access();
      expect(result.status, p).toBe(1);
      expect(result.stderr, p).toContain(`${p}:`);
    }
  });

  it('fails when port 80 answers', () => {
    site({}, 'open');
    const result = access();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('port 80');
  });

  it.each([[['argocd.cashight.nghuy.link']], [['192.0.2.7', 'x']], [['']]])('refuses the arguments %j', (args) => {
    site();
    expect(access(...args).status).toBe(1);
    expect(recorded()).toEqual([]);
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
  const KINDS = ['ConfigMap', 'Service', 'ServiceAccount', 'PodDisruptionBudget', 'Gateway', 'HTTPRoute', 'GCPGatewayPolicy', 'HealthCheckPolicy'];
  const manifest = (marker = 'one', image = `registry.example/cashight-backend@sha256:${'d'.repeat(64)}`, kinds = KINDS) =>
    `apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: ${marker}\nspec:\n  template:\n    metadata:\n      annotations:\n        example: ${marker}\n    spec:\n      containers:\n        - image: ${image}\n          name: app\n${kinds.map((kind) => `---\nkind: ${kind}\nmetadata:\n  name: ${marker}\n`).join('')}`;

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
    // Argo CD removes from the cluster what is missing here.
    ...KINDS.map((kind) => [`has no ${kind}`, manifest('one', undefined, KINDS.filter((k) => k !== kind))]),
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

  // Argo CD is played by the stubs: each cluster runs what the branch says.
  describe('release-clusters.sh', () => {
    const ADDRESS: Record<string, string> = { [LIVE]: '192.0.2.2', [OTHER]: '192.0.2.1' };
    const OLD_HASH = 'old1234';
    const NEW_HASH = 'new5678';
    const work = () => path.join(dir, 'work');

    interface Setup {
      clusters?: string[];
      /** The cluster the API hostname points at. */
      live?: string;
      /** Clusters that have never had a release. */
      fresh?: string[];
      /** The cluster whose /health stays on the old version. */
      unhealthy?: string;
      /** The cluster on which Argo CD cannot apply the new version. */
      stuck?: string;
      smokeFails?: boolean;
    }

    function setup({ clusters = [LIVE, OTHER], live = LIVE, fresh = [], unhealthy = 'none', stuck = 'none', smokeFails = false }: Setup = {}) {
      mkdirSync(path.join(repo, 'deploy/gke/clusters'), { recursive: true });
      for (const name of clusters) {
        mkdirSync(path.join(repo, 'deploy/gke/clusters', name));
        writeFileSync(path.join(dir, `${name}.yaml`), manifest(`new-${name}`));
        if (!fresh.includes(name)) expect(commit(name, manifest(`old-${name}`)).status).toBe(0);
      }
      stub('gcloud', 'echo credentials > "$KUBECONFIG"');
      const runs = `runs() { if git --git-dir="${remote}" show "deploy:clusters/$1/manifests.yaml" 2>/dev/null | grep -q 'name: new-'; then echo ${NEW_HASH}; else echo ${OLD_HASH}; fi; }`;
      stub(
        'kubectl',
        `${runs}
if [ "$1" = kustomize ]; then cat "${dir}/$(basename "$2").yaml"; exit; fi
name=$(basename "$KUBECONFIG" .kubeconfig)
echo "on $name: $*" >> "$CALLS"
case "$*" in
  "get applications"*)
    head=$(git --git-dir="${remote}" rev-parse deploy)
    sync=Synced phase=Succeeded
    if [ "$name" = "${stuck}" ] && [ "$(runs "$name")" = ${NEW_HASH} ]; then sync=OutOfSync phase=Failed; fi
    echo "argocd $name $sync $(git --git-dir="${remote}" log -1 --format=%s deploy)" >> "$CALLS"
    echo '{"status":{"sync":{"status":"'$sync'","revision":"'$head'"},"health":{"status":"Healthy"},"operationState":{"phase":"'$phase'","syncResult":{"revision":"'$head'"}}}}' ;;
  "get gateway"*) case "$name" in ${LIVE}) echo ${ADDRESS[LIVE]} ;; *) echo ${ADDRESS[OTHER]} ;; esac ;;
  "get rs"*"-o json") echo '{"items":[{"metadata":{"annotations":{"deployment.kubernetes.io/revision":"9"},"labels":{"pod-template-hash":"'$(runs "$name")'"}}},{"metadata":{"annotations":{"deployment.kubernetes.io/revision":"8"},"labels":{"pod-template-hash":"other"}}}]}' ;;
  *) exit 1 ;;
esac`,
      );
      stub('dig', `echo "${ADDRESS[live] ?? ''}"`);
      // Without --connect-to the request goes where DNS points.
      stub(
        'curl',
        `${runs}
target="${ADDRESS[live] ?? ''}"
case "$*" in *--connect-to*) target=$(sed -E 's/.*:443:([0-9.]+):443.*/\\1/' <<<"$*") ;; esac
name=${OTHER}; [ "$target" != ${ADDRESS[LIVE]} ] || name=${LIVE}
hash=$(runs "$name"); [ "$name" != "${unhealthy}" ] || hash=${OLD_HASH}
echo '{"revision":"'$hash'"}'`,
      );
      stub('node', `echo "smoke scope=$SMOKE_SCOPE to=\${SMOKE_API_CONNECT_TO:-dns} cached=\${SMOKE_ACCEPT_CACHED_COSTS:-no} token=\${GITHUB_TOKEN:-none}" >> "$CALLS"\nexit ${smokeFails ? 1 : 0}`);
    }

    const release = (command: string, env: Record<string, string> = {}) =>
      script('release-clusters.sh', [command, work()], {
        SHA,
        API_URL: 'https://api.example.test',
        POLL_SECONDS: '0',
        STABLE_CHECKS: '2',
        // Long enough for a busy machine; a healthy cluster answers at once.
        HEALTH_TIMEOUT: '20',
        ...env,
      });
    const subjects = () => git(remote, 'log', '--reverse', '--format=%s', 'deploy').split('\n');
    const smokes = () => recorded().filter((l) => l.startsWith('smoke '));
    const RELEASED = (name: string) => `release(${name}): ${SHA.slice(0, 12)}`;
    const onPush = (body: string) => {
      const hook = path.join(remote, 'hooks/pre-receive');
      writeFileSync(hook, `#!/bin/sh\nread old new ref\n${body}\n`);
      chmodSync(hook, 0o755);
    };

    it('records the head of the branch, and credentials for each cluster in a file of its own', () => {
      setup();
      const result = release('record');
      expect(result.status, result.stderr).toBe(0);
      expect(readFileSync(path.join(work(), 'deploy.head'), 'utf8')).toBe(`${head()}\n`);
      for (const name of [LIVE, OTHER]) {
        expect(readFileSync(path.join(work(), `${name}.kubeconfig`), 'utf8')).toBe('credentials\n');
        expect(recorded()).toContain(`gcloud container clusters get-credentials ${name} --location asia-southeast1 --project cashight --dns-endpoint`);
      }
    });

    it('releases to the live cluster first: commit, Argo CD, /health, smoke tests', () => {
      setup();
      release('record');
      const before = count();
      const result = release('deploy');
      expect(result.status, result.stderr).toBe(0);
      // Not the folder order: cashight-gke-2/ sorts before cashight-gke/.
      expect(subjects().slice(before)).toEqual([RELEASED(LIVE), RELEASED(OTHER)]);
      expect([content(LIVE), content(OTHER)]).toEqual([manifest(`new-${LIVE}`), manifest(`new-${OTHER}`)]);
      const steps = recorded()
        .filter((l) => /^(argocd|smoke) |^curl /.test(l))
        .map((l) => l.replace(/^curl.*/, 'health').replace(/ token=.*/, ''));
      expect(steps.filter((l, i) => l !== steps[i - 1])).toEqual([
        `argocd ${LIVE} Synced ${RELEASED(LIVE)}`,
        'health',
        'smoke scope=api to=dns cached=no',
        `argocd ${OTHER} Synced ${RELEASED(OTHER)}`,
        'health',
        `smoke scope=api to=${ADDRESS[OTHER]} cached=true`,
      ]);
    });

    it('checks every cluster by address while DNS points at none', () => {
      setup({ live: 'nowhere' });
      release('record');
      const result = release('deploy');
      expect(result.status, result.stderr).toBe(0);
      expect(smokes().map((l) => l.match(/to=(\S+) cached=(\S+)/)!.slice(1))).toEqual([
        [ADDRESS[OTHER], 'no'],
        [ADDRESS[LIVE], 'true'],
      ]);
    });

    it('passes again when it is run again, without a second commit', () => {
      setup();
      release('record');
      release('deploy');
      const before = count();
      const result = release('deploy');
      expect(result.status, result.stderr).toBe(0);
      expect(count()).toBe(before);
    });

    it('gives the write token to the branch script alone', () => {
      setup();
      release('record');
      expect(release('deploy', { GITHUB_TOKEN: 'made-up' }).status).toBe(0);
      expect(smokes()).toHaveLength(2);
      expect(smokes().every((l) => l.endsWith('token=none'))).toBe(true);
    });

    it.each([
      ['Argo CD cannot apply it', { stuck: LIVE }],
      ['/health stays on the old version', { unhealthy: LIVE }],
      ['the smoke tests fail', { smokeFails: true }],
    ])('leaves the other cluster alone when %s, and goes back', (_case, failure) => {
      setup(failure);
      release('record');
      const before = count();
      expect(release('deploy', { HEALTH_TIMEOUT: '1' }).status).toBe(1);
      expect(subjects().slice(before)).toEqual([RELEASED(LIVE)]);
      writeFileSync(calls, '');
      const result = release('rollback');
      expect(result.status).toBe(1);
      expect([content(LIVE), content(OTHER)]).toEqual([manifest(`old-${LIVE}`), manifest(`old-${OTHER}`)]);
      expect(count()).toBe(before + 2);
      // Waits for the commit that goes back, then for the earlier version.
      expect(recorded()).toContainEqual(expect.stringMatching(new RegExp(`^argocd ${LIVE} Synced revert to `)));
      expect(result.stdout).toContain(`/health reports ${OLD_HASH}`);
      expect(recorded().some((l) => l.startsWith(`argocd ${OTHER} `))).toBe(false);
    });

    it('goes back on both clusters with one commit when the second fails', () => {
      setup({ unhealthy: OTHER });
      release('record');
      const before = count();
      expect(release('deploy', { HEALTH_TIMEOUT: '5' }).status).toBe(1);
      const result = release('rollback');
      expect(result.status).toBe(1);
      expect([content(LIVE), content(OTHER)]).toEqual([manifest(`old-${LIVE}`), manifest(`old-${OTHER}`)]);
      expect(count()).toBe(before + 3);
      for (const name of [LIVE, OTHER]) expect(result.stdout).toContain(`${name} runs the earlier release again`);
    });

    it('changes nothing when the release failed before its first commit', () => {
      setup();
      release('record');
      const before = head();
      expect(release('rollback').status).toBe(1);
      expect(head()).toBe(before);
      expect(recorded().some((l) => l.startsWith('argocd '))).toBe(false);
    });

    it('changes nothing when not even the state was recorded', () => {
      setup();
      const before = head();
      expect(release('rollback').status).toBe(1);
      expect(release('deploy').status).toBe(1);
      expect(head()).toBe(before);
    });

    // There is no earlier version to wait for.
    it("does not wait for a cluster whose first release failed", () => {
      setup({ fresh: [OTHER], unhealthy: OTHER });
      release('record');
      expect(release('deploy', { HEALTH_TIMEOUT: '5' }).status).toBe(1);
      writeFileSync(calls, '');
      const result = release('rollback');
      expect(result.status).toBe(1);
      expect(files()).toEqual([`clusters/${LIVE}/manifests.yaml`]);
      expect(recorded().some((l) => l.startsWith(`argocd ${OTHER} `))).toBe(false);
      expect(result.stdout).toContain(`${OTHER} had no earlier release`);
      expect(result.stdout).toContain(`${LIVE} runs the earlier release again`);
    });

    it('says so when it cannot go back', () => {
      setup({ smokeFails: true });
      release('record');
      release('deploy');
      onPush('exit 1');
      const result = release('rollback');
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('deploy still names the failed release');
    });

    it('commits nothing when one cluster cannot be rendered or is refused', () => {
      setup();
      release('record');
      const before = head();
      writeFileSync(path.join(dir, `${OTHER}.yaml`), manifest('new', 'busybox'));
      expect(release('deploy').status).not.toBe(0);
      rmSync(path.join(dir, `${OTHER}.yaml`));
      expect(release('deploy').status).not.toBe(0);
      expect(head()).toBe(before);
    });

    it('tries a push again before it fails the release', () => {
      setup();
      release('record');
      onPush(`[ -f "${dir}/failed-once" ] || { : > "${dir}/failed-once"; exit 1; }`);
      const result = release('deploy');
      expect(result.status, result.stderr).toBe(0);
    });

    it('fails when there is no cluster, no commit to release or no such command', () => {
      setup({ clusters: [] });
      expect(release('record').stderr).toContain('no cluster');
      mkdirSync(path.join(repo, 'deploy/gke/clusters', LIVE));
      release('record');
      expect(release('deploy', { SHA: '' }).status).not.toBe(0);
      for (const command of ['destroy', 'publish', 'prune']) expect(release(command).status).toBe(1);
      expect(head()).toBe('');
    });

    describe('a drill', () => {
      it('rolls out a version of its own, passes every check, then fails', () => {
        setup();
        release('record');
        const result = release('deploy', { RELEASE_DRILL: '4242' });
        expect(result.status).toBe(1);
        expect(result.stderr).toContain('drill');
        expect(smokes()).toHaveLength(2);
        for (const name of [LIVE, OTHER]) {
          const file = path.join(dir, 'drill.yaml');
          writeFileSync(file, content(name));
          const read = (expression: string) => spawnSync('yq', ['-N', expression, file], { encoding: 'utf8' }).stdout.trim();
          expect(read('select(.kind == "Deployment") | .spec.template.metadata.annotations."cashight.nghuy.link/drill" | tag + " " + .')).toBe('!!str 4242');
          expect(read('select(.kind != "Deployment") | .spec')).not.toContain('4242');
        }
        expect(release('rollback').status).toBe(1);
        expect(content(LIVE)).toBe(manifest(`old-${LIVE}`));
      });

      it('that fails its checks does not pass for a good one', () => {
        setup({ smokeFails: true });
        release('record');
        const result = release('deploy', { RELEASE_DRILL: '4242' });
        expect(result.status).toBe(1);
        expect(result.stderr).not.toContain('drill');
      });

      it('needs the number of a run', () => {
        setup();
        release('record');
        const before = head();
        expect(release('deploy', { RELEASE_DRILL: 'yes' }).status).toBe(1);
        expect(head()).toBe(before);
      });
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
