import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// The scripts that work on one named cluster, or on all of them, with stub CLIs
// first on PATH. Every stub appends "<tool> <args>" to $CALLS.
const root = path.resolve(__dirname, '../..');
const script = (name: string) => path.join(root, 'scripts/gke', name);

let dir: string;
let calls: string;

function stub(name: string, body: string) {
  const file = path.join(dir, 'bin', name);
  writeFileSync(file, `#!/usr/bin/env bash\necho "${name} $*" >> "$CALLS"\n${body}\n`);
  chmodSync(file, 0o755);
}

function run(name: string, args: string[], env: Record<string, string> = {}) {
  return spawnSync('bash', [script(name), ...args], {
    cwd: root,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${path.join(dir, 'bin')}:${process.env.PATH}`,
      CALLS: calls,
      // Never the real ones: a stub writes to $KUBECONFIG, and apply.sh falls
      // back to the one in $HOME.
      HOME: dir,
      KUBECONFIG: path.join(dir, 'kubeconfig'),
      ...env,
    },
  });
}

function recorded() {
  return readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean);
}

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'gke-cluster-scripts-'));
  mkdirSync(path.join(dir, 'bin'));
  calls = path.join(dir, 'calls.log');
  writeFileSync(calls, '');
  // No test may reach a real cloud, cluster or repository by leaving one out.
  for (const cli of ['terraform', 'gcloud', 'kubectl', 'aws', 'gh', 'curl', 'dig', 'node']) stub(cli, 'exit 1');
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('apply-cluster.sh', () => {
  const change = (address: string, actions: string[]) => ({ address, change: { actions } });

  function stubTerraform(changes = [change('google_container_cluster.this', ['create'])]) {
    writeFileSync(path.join(dir, 'plan.json'), JSON.stringify({ resource_changes: changes }));
    stub(
      'terraform',
      `echo "data-dir $TF_DATA_DIR" >> "$CALLS"
case "$*" in *" show -json "*) cat "${path.join(dir, 'plan.json')}" ;; esac
exit 0`,
    );
  }
  const terraform = () => recorded().filter((l) => l.startsWith('terraform '));

  it('refuses a name without a committed settings file, before any call', () => {
    stubTerraform();
    for (const args of [[], ['cashight-other-gke'], ['../gke'], ['cashight-gke', '--force']]) {
      expect(run('apply-cluster.sh', args).status).toBe(1);
    }
    expect(recorded()).toEqual([]);
  });

  it("keeps every cluster's state apart", () => {
    stubTerraform();
    const result = run('apply-cluster.sh', ['cashight-gke']);
    expect(result.status, result.stderr).toBe(0);
    const init = terraform()[0];
    expect(init).toContain('-chdir=terraform/cluster init');
    expect(init).toContain('-reconfigure');
    expect(init).toContain('-backend-config=key=cashight/cluster/cashight-gke/terraform.tfstate');
    expect(recorded().some((l) => l.includes('-migrate-state'))).toBe(false);
    const dataDirs = recorded().filter((l) => l.startsWith('data-dir '));
    expect(dataDirs).toHaveLength(terraform().length);
    expect(dataDirs.every((l) => l.endsWith('/terraform/cluster/.terraform-clusters/cashight-gke'))).toBe(true);
  });

  it('applies exactly the plan it showed', () => {
    stubTerraform();
    const result = run('apply-cluster.sh', ['cashight-gke']);
    expect(result.status, result.stderr).toBe(0);
    const plan = terraform().find((l) => / plan /.test(l))!;
    expect(plan).toContain('-var-file=clusters/cashight-gke.tfvars');
    const file = plan.match(/-out=(\S+)/)![1];
    expect(terraform().filter((l) => / apply /.test(l))).toEqual([expect.stringMatching(new RegExp(` ${file}$`))]);
  });

  it('--plan-only never applies', () => {
    stubTerraform();
    const result = run('apply-cluster.sh', ['cashight-gke', '--plan-only']);
    expect(result.status, result.stderr).toBe(0);
    expect(terraform().some((l) => / apply /.test(l))).toBe(false);
  });

  it.each([
    ['destroys', ['delete']],
    ['replaces', ['delete', 'create']],
    ['replaces, new one first', ['create', 'delete']],
  ])('refuses a plan that %s something', (_, actions) => {
    stubTerraform([change('google_compute_global_address.api', actions)]);
    const result = run('apply-cluster.sh', ['cashight-gke']);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('google_compute_global_address.api');
    expect(terraform().some((l) => / apply /.test(l))).toBe(false);
  });

  describe('--allow-destroy', () => {
    const EDIT = 'kubernetes_role_binding_v1.ci_edit';
    const applied = () => terraform().some((l) => / apply /.test(l));

    it('lets a plan destroy exactly the named object', () => {
      stubTerraform([change(EDIT, ['delete'])]);
      const result = run('apply-cluster.sh', ['cashight-gke', '--allow-destroy', EDIT]);
      expect(result.status, result.stderr).toBe(0);
      expect(applied()).toBe(true);
    });

    it('may be given more than once, next to --plan-only', () => {
      stubTerraform([change(EDIT, ['delete']), change('helm_release.argocd', ['delete'])]);
      const args = ['cashight-gke', '--allow-destroy', EDIT, '--plan-only', '--allow-destroy', 'helm_release.argocd'];
      const result = run('apply-cluster.sh', args);
      expect(result.status, result.stderr).toBe(0);
      expect(applied()).toBe(false);
    });

    it('still refuses anything else, and names only that', () => {
      stubTerraform([change(EDIT, ['delete']), change('kubernetes_namespace_v1.cashight', ['delete'])]);
      const result = run('apply-cluster.sh', ['cashight-gke', '--allow-destroy', EDIT]);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('kubernetes_namespace_v1.cashight');
      expect(result.stderr).not.toContain(EDIT);
      expect(applied()).toBe(false);
    });

    it('does not take a name for a pattern', () => {
      stubTerraform([change('helm_release.argocd_app[0]', ['delete'])]);
      expect(run('apply-cluster.sh', ['cashight-gke', '--allow-destroy', 'helm_release.argocd']).status).toBe(1);
      expect(applied()).toBe(false);
    });

    it('refuses the plan when the comparison itself fails', () => {
      stubTerraform([change('kubernetes_namespace_v1.argocd', ['delete'])]);
      stub('grep', 'exit 2');
      expect(run('apply-cluster.sh', ['cashight-gke', '--allow-destroy', EDIT]).status).toBe(1);
      expect(applied()).toBe(false);
    });

    // The cluster, its address, its API role and the API's namespace: never by an option.
    it.each([[[]], [['kubernetes_namespace_v1.cashight']], [['google_container_cluster.this']], [['aws_iam_role.api']], [['module.x.aws_iam_role.api']]])(
      'refuses the value %j, before any call',
      (value) => {
        stubTerraform();
        expect(run('apply-cluster.sh', ['cashight-gke', '--allow-destroy', ...value]).status).toBe(1);
        expect(recorded()).toEqual([]);
      },
    );
  });
});

// kustomize and yq are slow on a busy CI runner.
describe('deploy/gke/clusters', { timeout: 30_000 }, () => {
  const clusters = readdirSync(path.join(root, 'deploy/gke/clusters'));

  it('names at least one cluster', () => {
    expect(clusters.length).toBeGreaterThan(0);
  });

  it.each(clusters)('%s sets its own four values', (name) => {
    const out = spawnSync(
      'bash',
      ['-c', `kubectl kustomize "deploy/gke/clusters/${name}" | yq -o=json -I=0 '.' | jq -s '.'`],
      { cwd: root, encoding: 'utf8' },
    );
    expect(out.status, out.stderr).toBe(0);
    expect(out.stdout).not.toContain('set-by-cluster');
    const docs = JSON.parse(out.stdout);
    const one = (kind: string) => docs.find((d: { kind: string }) => d.kind === kind);
    expect(one('Gateway').metadata.annotations['networking.gke.io/certmap']).toBe(name);
    expect(one('Gateway').spec.addresses).toEqual([{ type: 'NamedAddress', value: `${name}-api` }]);
    expect(one('GCPGatewayPolicy').spec.default.sslPolicy).toBe(`${name}-api`);
    const env: { name: string; value?: string }[] = one('Deployment').spec.template.spec.containers[0].env;
    expect(env.filter((e) => e.name === 'AWS_ROLE_ARN').map((e) => e.value)).toEqual([
      expect.stringMatching(new RegExp(`^arn:aws:iam::\\d{12}:role/${name}-api$`)),
    ]);
  });
});

describe('cluster-outputs.sh', () => {
  beforeEach(() => {
    stub('terraform', `echo "data-dir \${TF_DATA_DIR:-none}" >> "$CALLS"\ncase "$*" in *output*) echo '{}' ;; esac\nexit 0`);
  });

  it("reads a cluster from that cluster's own state", () => {
    const result = run('cluster-outputs.sh', ['cashight-gke']);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe('{}\n');
    const log = recorded();
    expect(log[0]).toContain('-backend-config=key=cashight/cluster/cashight-gke/terraform.tfstate');
    expect(log).toContain('terraform -chdir=terraform/cluster output -json');
    expect(log.filter((l) => l.startsWith('data-dir ')).every((l) => l.endsWith('.terraform-clusters/cashight-gke'))).toBe(true);
  });

  it('refuses a name that is not a cluster', () => {
    expect(run('cluster-outputs.sh', ['../gke']).status).toBe(1);
    expect(recorded()).toEqual([]);
  });
});

describe('check-overlay.sh', { timeout: 30_000 }, () => {
  // `kubectl kustomize` only reads local files; the manifests need the real one.
  beforeEach(() => rmSync(path.join(dir, 'bin', 'kubectl')));

  // Every value the committed manifests hold, as Terraform would report it.
  function outputs(name: string, change: Record<string, string> = {}) {
    const yq = (expression: string, file: string) =>
      spawnSync('yq', ['-r', expression, path.join(root, 'deploy/gke/base', file)], { encoding: 'utf8' }).stdout.trim();
    const env = (key: string) => yq(`.data.${key}`, 'env.yaml');
    const wrap = (values: Record<string, string>) =>
      JSON.stringify(Object.fromEntries(Object.entries(values).map(([k, value]) => [k, { value }])));
    const file = (label: string, values: Record<string, string>) => {
      const target = path.join(dir, `${label}.json`);
      writeFileSync(target, wrap(values));
      return target;
    };
    return {
      GKE_DATA_OUTPUTS_JSON: file('data', {
        uploads_bucket_name: env('UPLOAD_BUCKET'),
        cost_exports_bucket_name: env('EXPORT_BUCKET'),
        billing_export_dataset_id: env('GCP_BILLING_DATASET'),
      }),
      GKE_OUTPUTS_JSON: file('gke', {
        project_id: 'cashight',
        shared_table_name: env('TABLE_NAME'),
        shared_statements_bucket_name: env('STATEMENTS_BUCKET'),
        cognito_user_pool_id: env('COGNITO_USER_POOL_ID'),
        gcp_spa_client_id: env('COGNITO_CLIENT_IDS').split(',')[0],
        app_hostname: 'cashight.nghuy.link',
        api_hostname: 'api.cashight.nghuy.link',
        artifact_repository: 'asia-southeast1-docker.pkg.dev/cashight/cashight',
      }),
      GKE_CLUSTER_OUTPUTS_JSON: file('cluster', {
        api_role_arn: `arn:aws:iam::010382427026:role/${name}-api`,
        certificate_map_name: name,
        static_ip_name: `${name}-api`,
        ssl_policy_name: `${name}-api`,
        ...change,
      }),
    };
  }

  it("passes when the committed values are the named cluster's", () => {
    const result = run('check-overlay.sh', ['cashight-gke'], outputs('cashight-gke'));
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  });

  it("fails on another cluster's address", () => {
    const result = run(
      'check-overlay.sh',
      ['cashight-gke'],
      outputs('cashight-gke', { static_ip_name: 'cashight-other-gke-api' }),
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Gateway NamedAddress');
  });

  it('needs a cluster that has a folder', () => {
    expect(run('check-overlay.sh', []).status).toBe(1);
    expect(run('check-overlay.sh', ['cashight-other-gke']).status).toBe(1);
  });
});

describe('release-clusters.sh', { timeout: 30_000 }, () => {
  const ADDRESS: Record<string, string> = { 'cashight-gke': '192.0.2.2', 'cashight-old-gke': '192.0.2.1' };
  let work: string;

  interface Setup {
    clusters?: string[];
    /** The cluster api.cashight.nghuy.link points at. */
    live?: string;
    /** The cluster whose /health stays on the old revision. */
    unhealthy?: string;
    /** The cluster on which `rollout undo` errors. */
    undoFails?: string;
    /** A cluster that was never deployed to: no Deployment and no Gateway. */
    fresh?: string;
  }

  function setup({ clusters = Object.keys(ADDRESS), live = 'cashight-old-gke', ...rest }: Setup = {}) {
    work = path.join(dir, 'work');
    mkdirSync(work);
    mkdirSync(path.join(dir, 'clusters'));
    for (const name of clusters) mkdirSync(path.join(dir, 'clusters', name));
    stub('gcloud', 'echo credentials > "$KUBECONFIG"');
    // Each cluster is known by its kubeconfig. The revision is 4 until
    // `kubectl apply` makes it 5.
    stub(
      'kubectl',
      `name=$(basename "$KUBECONFIG" .kubeconfig)
echo "on $name: $*" >> "$CALLS"
applied="${dir}/$name.applied"
fresh=false
[ "$name" = "${rest.fresh ?? 'none'}" ] && [ ! -f "$applied" ] && fresh=true
case "$*" in
  "apply -k"*) touch "$applied" ;;
  "get deployment"*) if $fresh; then exit 1; elif [ -f "$applied" ]; then echo 5; else echo 4; fi ;;
  "get gateway"*) if $fresh; then exit 1; elif [ "$name" = cashight-gke ]; then echo 192.0.2.2; else echo 192.0.2.1; fi ;;
  "get rs"*"-o json") echo '{"items":[{"metadata":{"annotations":{"deployment.kubernetes.io/revision":"5"},"labels":{"pod-template-hash":"new5678"}}}]}' ;;
  "rollout undo"*) [ "$name" != "${rest.undoFails ?? 'none'}" ] || exit 1 ;;
esac
exit 0`,
    );
    stub('dig', `echo "${ADDRESS[live] ?? ''}"`);
    const old = rest.unhealthy ? ADDRESS[rest.unhealthy] : 'none';
    // Without --connect-to the request goes where DNS points.
    stub(
      'curl',
      `target="${ADDRESS[live] ?? ''}"
case "$*" in *--connect-to*) target=$(sed -E 's/.*:443:([0-9.]+):443.*/\\1/' <<<"$*") ;; esac
if [ "$target" = "${old}" ]; then echo '{"revision":"old1234"}'; else echo '{"revision":"new5678"}'; fi`,
    );
    stub('node', 'echo "smoke scope=$SMOKE_SCOPE to=${SMOKE_API_CONNECT_TO:-dns} cached=${SMOKE_ACCEPT_CACHED_COSTS:-no}" >> "$CALLS"');
  }

  const release = (command: string, env: Record<string, string> = {}) =>
    run('release-clusters.sh', [command, work], {
      CLUSTERS_DIR: path.join(dir, 'clusters'),
      API_URL: 'https://api.example.test',
      POLL_SECONDS: '0',
      STABLE_CHECKS: '2',
      // Long enough for a busy machine; a healthy cluster answers at once.
      HEALTH_TIMEOUT: '20',
      ...env,
    });
  const on = (name: string, fragment: string) => recorded().filter((l) => l.startsWith(`on ${name}: `) && l.includes(fragment));
  const applies = () => recorded().filter((l) => /^on \S+: apply -k/.test(l)).map((l) => l.split(' ')[1].replace(':', ''));
  const smokes = () => recorded().filter((l) => l.startsWith('smoke '));

  it('records each cluster in files of its own', () => {
    setup();
    const result = release('record');
    expect(result.status, result.stderr).toBe(0);
    for (const name of Object.keys(ADDRESS)) {
      expect(readFileSync(path.join(work, `${name}.kubeconfig`), 'utf8')).toBe('credentials\n');
      expect(readFileSync(path.join(work, `${name}.state`), 'utf8')).toBe('deployment=4\n');
      expect(recorded()).toContain(
        `gcloud container clusters get-credentials ${name} --location asia-southeast1 --project cashight --dns-endpoint`,
      );
    }
  });

  it('deploys to the live cluster first, with the strict cost check', () => {
    setup();
    release('record');
    const result = release('deploy');
    expect(result.status, result.stderr).toBe(0);
    // Not the folder order: cashight-gke sorts first.
    expect(applies()).toEqual(['cashight-old-gke', 'cashight-gke']);
    expect(smokes()).toEqual(['smoke scope=api to=dns cached=no', 'smoke scope=api to=192.0.2.2 cached=true']);
    for (const name of Object.keys(ADDRESS)) {
      expect(on(name, `apply -k ${path.join(dir, 'clusters', name)}`)).toHaveLength(1);
      expect(on(name, 'rollout status deployment/cashight-api')).toHaveLength(1);
    }
  });

  it('gives a new cluster its first release after the live one', () => {
    setup({ fresh: 'cashight-gke' });
    expect(release('record').status).toBe(0);
    expect(readFileSync(path.join(work, 'cashight-gke.state'), 'utf8')).toBe('');
    const result = release('deploy');
    expect(result.status, result.stderr).toBe(0);
    expect(applies()).toEqual(['cashight-old-gke', 'cashight-gke']);
  });

  it('checks every cluster by address while DNS points at none', () => {
    setup({ live: 'nowhere' });
    release('record');
    const result = release('deploy');
    expect(result.status, result.stderr).toBe(0);
    expect(smokes()).toEqual(['smoke scope=api to=192.0.2.2 cached=no', 'smoke scope=api to=192.0.2.1 cached=true']);
  });

  it('leaves the other clusters alone when the live one fails', () => {
    setup({ unhealthy: 'cashight-old-gke' });
    release('record');
    expect(release('deploy', { HEALTH_TIMEOUT: '1' }).status).toBe(1);
    expect(applies()).toEqual(['cashight-old-gke']);
    expect(smokes()).toEqual([]);
    expect(release('rollback').status).toBe(1);
    expect(on('cashight-old-gke', 'rollout undo')).toHaveLength(1);
    expect(on('cashight-gke', 'rollout undo')).toEqual([]);
  });

  it('rolls back every cluster when the second one fails, even if one undo errors', () => {
    setup({ unhealthy: 'cashight-gke', undoFails: 'cashight-old-gke' });
    release('record');
    expect(release('deploy', { HEALTH_TIMEOUT: '5' }).status).toBe(1);
    expect(applies()).toEqual(['cashight-old-gke', 'cashight-gke']);
    const result = release('rollback');
    expect(result.status).toBe(1);
    for (const name of Object.keys(ADDRESS)) {
      expect(on(name, 'rollout undo deployment/cashight-api -n cashight --to-revision=4')).toHaveLength(1);
    }
  });

  it('prunes every cluster', () => {
    setup();
    release('record');
    expect(release('prune').status).toBe(0);
    for (const name of Object.keys(ADDRESS)) expect(on(name, 'get configmap')).toHaveLength(1);
  });

  it('refuses to deploy before the state is recorded', () => {
    setup();
    expect(release('deploy').status).toBe(1);
    expect(applies()).toEqual([]);
  });

  it('fails when there is no cluster', () => {
    setup({ clusters: [] });
    for (const command of ['record', 'deploy']) {
      const result = release(command);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('no cluster');
    }
    expect(recorded()).toEqual([]);
  });

  it('refuses an unknown command', () => {
    setup();
    expect(release('destroy').status).toBe(1);
    expect(recorded()).toEqual([]);
  });
});

describe('switch-cluster.sh', () => {
  const OLD = 'cashight-old-gke';
  const NEW = 'cashight-gke';
  const ADDRESS: Record<string, string> = { [OLD]: '192.0.2.1', [NEW]: '192.0.2.2' };
  const SWITCHED = { address: 'aws_route53_record.api[0]', change: { actions: ['update'], after: { records: [ADDRESS[NEW]] } } };
  let tfvars: string;

  interface Setup {
    live?: string;
    dnsLive?: string;
    certState?: string;
    health?: string | null;
    lastRun?: string;
    versions?: Record<string, string>;
    changes?: unknown[];
    applyFails?: boolean;
    resolvesTo?: string;
    /** A cluster whose control plane does not answer. */
    unreachable?: string;
  }

  function setup({
    live = OLD,
    dnsLive = 'true',
    certState = 'ACTIVE',
    health = '{"status":"ok","revision":"new5678"}',
    lastRun = 'completed success',
    versions = { [OLD]: 'aaaa', [NEW]: 'aaaa' },
    changes = [SWITCHED],
    applyFails = false,
    resolvesTo = ADDRESS[NEW],
    unreachable = 'none',
  }: Setup = {}) {
    for (const name of Object.keys(ADDRESS)) mkdirSync(path.join(dir, 'clusters', name), { recursive: true });
    tfvars = path.join(dir, 'terraform.tfvars');
    writeFileSync(tfvars, `project_id   = "cashight"\nlive_cluster = "${live}"\ndns_live     = true\n`);
    writeFileSync(path.join(dir, 'plan.json'), JSON.stringify({ resource_changes: changes }));
    stub(
      'terraform',
      `case "$*" in
  *"output -raw live_cluster"*) echo -n ${live} ;;
  *"output -raw dns_live"*) echo -n ${dnsLive} ;;
  *"output -raw project_id"*) echo -n cashight ;;
  *" show -json "*) cat "${path.join(dir, 'plan.json')}" ;;
  *" apply "*) echo "tfvars at apply: $(grep live_cluster "${tfvars}")" >> "$CALLS"; ${applyFails ? 'exit 1' : 'exit 0'} ;;
esac
exit 0`,
    );
    stub(
      'gcloud',
      `case "$*" in
  *"get-credentials ${unreachable} "*) exit 1 ;;
  *"get-credentials"*) echo credentials > "$KUBECONFIG" ;;
  *"certificates describe"*) echo "${certState}" ;;
  *"addresses describe ${NEW}-api "*) echo ${ADDRESS[NEW]} ;;
  *"addresses describe ${OLD}-api "*) echo ${ADDRESS[OLD]} ;;
  *"addresses describe ${NEW}-argocd "*) echo 192.0.2.12 ;;
esac
exit 0`,
    );
    stub(
      'kubectl',
      `name=$(basename "$KUBECONFIG" .kubeconfig)
case "$*" in
  *"get deployment"*) if [ "$name" = ${NEW} ]; then echo -n "${versions[NEW]}"; else echo -n "${versions[OLD]}"; fi ;;
  *"get rs"*) echo '{"items":[{"metadata":{"annotations":{"deployment.kubernetes.io/revision":"9"},"labels":{"pod-template-hash":"new5678"}}},{"metadata":{"annotations":{"deployment.kubernetes.io/revision":"10"},"labels":{"pod-template-hash":"new5678"}}}]}' ;;
esac
exit 0`,
    );
    stub('curl', health === null ? 'exit 22' : `echo '${health}'`);
    stub('gh', `echo "${lastRun}"`);
    stub('dig', `case "$*" in *" NS "*) echo ns-1.awsdns-01.org. ;; *) echo "${resolvesTo}" ;; esac`);
    stub('node', 'exit 0');
  }

  const go = (args: string[]) =>
    run('switch-cluster.sh', args, {
      TFVARS: tfvars,
      CLUSTERS_DIR: path.join(dir, 'clusters'),
      POLL_SECONDS: '0',
      AUTHORITATIVE_TIMEOUT_SECONDS: '0',
      RESOLVER_TIMEOUT_SECONDS: '0',
    });
  const applied = () => recorded().some((l) => l.startsWith('terraform') && / apply /.test(l));
  const saved = () => readFileSync(tfvars, 'utf8');

  it('checks, saves the new name, applies the plan it checked, then verifies through DNS', () => {
    setup();
    const result = go([NEW]);
    expect(result.status, result.stderr).toBe(0);
    const log = recorded();
    const plan = log.find((l) => l.startsWith('terraform') && / plan /.test(l))!;
    expect(plan).toContain(`-var live_cluster=${NEW}`);
    const file = plan.match(/-out=(\S+)/)![1];
    const apply = log.findIndex((l) => l.startsWith('terraform') && / apply /.test(l));
    expect(log[apply].endsWith(` ${file}`)).toBe(true);
    // Saved first: were the apply to stop halfway, a later apply.sh would
    // finish the switch rather than undo it.
    expect(log[apply + 1]).toBe(`tfvars at apply: live_cluster = "${NEW}"`);
    expect(saved()).toBe(`project_id   = "cashight"\nlive_cluster = "${NEW}"\ndns_live     = true\n`);
    const dns = log.findIndex((l) => l.startsWith('dig') && l.includes('@ns-1.awsdns-01.org.'));
    const smoke = log.findIndex((l) => l.startsWith('node scripts/smoke-serverless.mjs'));
    expect(dns).toBeGreaterThan(apply);
    expect(smoke).toBeGreaterThan(dns);
    expect(log.some((l) => l.includes(`certificates describe ${NEW}-api `))).toBe(true);
    expect(log.some((l) => l.startsWith('curl') && l.includes(`api.cashight.nghuy.link:443:${ADDRESS[NEW]}:443`))).toBe(true);
    expect(log.filter((l) => l.startsWith('terraform')).every((l) => l.includes('-chdir=terraform/gke '))).toBe(true);
  });

  describe("with Argo CD's own record", () => {
    const argocd = (records: string[], actions = ['update']) => ({ address: 'aws_route53_record.argocd[0]', change: { actions, after: { records } } });

    it('moves both', () => {
      setup({ changes: [SWITCHED, argocd(['192.0.2.12'])] });
      const result = go([NEW]);
      expect(result.status, result.stderr).toBe(0);
      expect(applied()).toBe(true);
    });

    it('finishes a switch that stopped between the two', () => {
      // Terraform keeps the new output even when the apply fails halfway, and
      // the script has already saved the name.
      setup({ live: NEW, changes: [argocd(['192.0.2.12'])] });
      const result = go([NEW]);
      expect(result.status, result.stderr).toBe(0);
      expect(applied()).toBe(true);
    });

    it("finishes one that stopped before the API's record", () => {
      setup({ live: NEW });
      const result = go([NEW]);
      expect(result.status, result.stderr).toBe(0);
      expect(applied()).toBe(true);
    });

    it('warns, and still moves the API, when the sign-in does not answer on the new cluster', () => {
      setup({ changes: [SWITCHED, argocd(['192.0.2.12'])] });
      const result = go([NEW]);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stderr).toContain('WARNING: argocd.cashight.nghuy.link');
      expect(applied()).toBe(true);
    });

    it('does not warn when it does', () => {
      setup({ changes: [SWITCHED, argocd(['192.0.2.12'])] });
      stub(
        'curl',
        `case "$*" in
  *" http://"*) exit 7 ;;
  *argocd.cashight.nghuy.link:443:192.0.2.12:443*) printf 'HTTP/2 401\\r\\nx-goog-iap-generated-response: true\\r\\n' ;;
  *) echo '{"status":"ok","revision":"new5678"}' ;;
esac`,
      );
      const result = go([NEW]);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stderr).not.toContain('WARNING');
    });

    it.each<[string, unknown[], string]>([
      ['it would point elsewhere', [SWITCHED, argocd(['192.0.2.99'])], '192.0.2.99'],
      ["it would point at the API's address", [SWITCHED, argocd([ADDRESS[NEW]])], ADDRESS[NEW]],
      ['it would be deleted', [SWITCHED, argocd([], ['delete'])], 'delete'],
      ['only it would move', [argocd(['192.0.2.12'])], "API's record"],
      ['a third thing changes', [SWITCHED, argocd(['192.0.2.12']), { address: 'aws_route53_record.app["A"]', change: { actions: ['update'] } }], 'app["A"]'],
    ])('refuses when %s', (_case, changes, message) => {
      setup({ changes });
      const result = go([NEW]);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(message);
      expect(applied()).toBe(false);
    });
  });

  it('switches back the same way', () => {
    const back = { ...SWITCHED, change: { actions: ['update'], after: { records: [ADDRESS[OLD]] } } };
    setup({ live: NEW, changes: [back], resolvesTo: ADDRESS[OLD] });
    const result = go([OLD]);
    expect(result.status, result.stderr).toBe(0);
    expect(recorded().some((l) => l.includes('certificates describe cashight-old-gke-api '))).toBe(true);
    expect(saved()).toContain(`live_cluster = "${OLD}"`);
  });

  // The way back must work when the cluster users are on is the broken one.
  const back = { ...SWITCHED, change: { actions: ['update'], after: { records: [ADDRESS[OLD]] } } };
  const broken: Setup = {
    live: NEW,
    changes: [back],
    resolvesTo: ADDRESS[OLD],
    lastRun: 'completed failure',
    versions: { [OLD]: 'aaaa', [NEW]: 'bbbb' },
    unreachable: NEW,
  };

  it('--emergency leaves a broken cluster without asking it, or the last release, anything', () => {
    setup(broken);
    const result = go([OLD, '--emergency']);
    expect(result.status, result.stderr).toBe(0);
    expect(applied()).toBe(true);
    expect(saved()).toContain(`live_cluster = "${OLD}"`);
    expect(recorded().some((l) => l.includes(`get-credentials ${NEW} `))).toBe(false);
  });

  it('without --emergency the same switch is refused, and the message names the option', () => {
    for (const overrides of [broken, { ...broken, lastRun: 'completed success' }]) {
      setup(overrides);
      const result = go([OLD]);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('--emergency');
      expect(applied()).toBe(false);
    }
  });

  it.each<[string, Setup, string]>([
    ['certificate', { certState: 'PROVISIONING' }, 'PROVISIONING'],
    ['health', { health: null }, '/health'],
    ['plan', { changes: [back, { address: 'google_compute_network.this', change: { actions: ['delete'] } }] }, 'google_compute_network.this'],
  ])("--emergency still checks the target's %s", (_name, overrides, message) => {
    setup({ ...broken, ...overrides });
    const result = go([OLD, '--emergency']);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(message);
    expect(applied()).toBe(false);
  });

  it('--check applies nothing and saves nothing', () => {
    setup();
    const before = saved();
    const result = go([NEW, '--check']);
    expect(result.status, result.stderr).toBe(0);
    expect(recorded().some((l) => / plan /.test(l))).toBe(true);
    expect(applied()).toBe(false);
    expect(saved()).toBe(before);
  });

  const extra = { address: 'google_monitoring_alert_policy.gke["pod-restarting"]', change: { actions: ['update'] } };
  const refusals: [string, Setup, string][] = [
    ['the stack is not on DNS yet', { dnsLive: 'false' }, 'go-live.sh'],
    ['the certificate is not ACTIVE', { certState: 'PROVISIONING' }, 'PROVISIONING'],
    ['/health fails through its address', { health: null }, '/health'],
    ['/health is not ok', { health: '{"status":"degraded","revision":"new5678"}' }, 'degraded'],
    ['/health comes from another revision', { health: '{"status":"ok","revision":"old1234"}' }, 'old1234'],
    ['the latest release is red', { lastRun: 'completed failure' }, 'completed failure'],
    ['a release is running', { lastRun: 'in_progress ' }, 'in_progress'],
    ['the clusters run different versions', { versions: { [OLD]: 'aaaa', [NEW]: 'bbbb' } }, 'bbbb'],
    ['a cluster has no release', { versions: { [OLD]: 'aaaa', [NEW]: '' } }, NEW],
    ['the plan changes something else too', { changes: [SWITCHED, extra] }, 'google_monitoring_alert_policy.gke["pod-restarting"]'],
    ['the plan replaces the record', { changes: [{ ...SWITCHED, change: { ...SWITCHED.change, actions: ['delete', 'create'] } }] }, 'delete,create'],
    ['the record would point elsewhere', { changes: [{ ...SWITCHED, change: { actions: ['update'], after: { records: ['192.0.2.99'] } } }] }, '192.0.2.99'],
    ['the plan would not move the record', { changes: [] }, 'changes nothing'],
  ];

  it.each(refusals)('refuses before any change when %s', (_name, overrides, message) => {
    setup(overrides);
    const before = saved();
    const result = go([NEW]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(message);
    expect(applied()).toBe(false);
    expect(saved()).toBe(before);
  });

  it('refuses a cluster no release deploys to, and wrong arguments, before any call', () => {
    setup();
    for (const args of [[], ['cashight-other-gke'], ['../clusters'], [NEW, '--now']]) expect(go(args).status).toBe(1);
    expect(recorded()).toEqual([]);
  });

  it('changes nothing when the cluster is already live', () => {
    // Something else waiting to be applied is not this script's business.
    setup({ live: NEW, changes: [extra] });
    const before = saved();
    const result = go([NEW]);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('already');
    expect(applied()).toBe(false);
    expect(saved()).toBe(before);
  });

  it('finishes a switch whose apply failed', () => {
    setup({ applyFails: true });
    expect(go([NEW]).status).toBe(1);
    expect(saved()).toContain(`live_cluster = "${NEW}"`);
    setup();
    writeFileSync(tfvars, `live_cluster = "${NEW}"\n`);
    expect(go([NEW]).status).toBe(0);
    expect(applied()).toBe(true);
  });

  it('fails before the smoke tests when DNS never moves', () => {
    setup({ resolvesTo: ADDRESS[OLD] });
    const result = go([NEW]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('does not resolve');
    expect(recorded().some((l) => l.startsWith('node'))).toBe(false);
  });

  it('a later apply.sh keeps the switched cluster', () => {
    setup();
    expect(go([NEW]).status).toBe(0);
    const before = saved();
    writeFileSync(calls, '');
    const result = run('apply.sh', [], { TFVARS: tfvars });
    expect(result.status, result.stderr).toBe(0);
    expect(recorded().find((l) => / plan /.test(l))).not.toContain('live_cluster');
    expect(saved()).toBe(before);
  });
});

describe('apply.sh', () => {
  const tfvars = () => path.join(dir, 'terraform.tfvars');

  it('refuses before any call when terraform.tfvars does not name the live cluster', () => {
    stub('terraform', 'exit 0');
    writeFileSync(tfvars(), 'project_id = "cashight"\n# live_cluster = "x"\n');
    const result = run('apply.sh', [], { TFVARS: tfvars() });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('live_cluster');
    expect(recorded()).toEqual([]);
  });

  // The first cluster is built after this folder is applied.
  it('succeeds before the live cluster exists', () => {
    stub('terraform', 'case "$*" in *"output -raw static_ip_address"*) exit 1 ;; *"output -raw live_cluster"*) echo -n cashight-gke ;; esac\nexit 0');
    stub('gcloud', 'exit 1');
    writeFileSync(tfvars(), 'live_cluster = "cashight-gke"\n');
    const result = run('apply.sh', [], { TFVARS: tfvars() });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('apply-cluster.sh cashight-gke');
  });
});

describe('deleting one cluster', () => {
  const OTHER = 'cashight-old-gke';
  const NAME = 'cashight-gke';
  const NEG = 'k8s1-0123abcd-cashight-cashight-api-8080-0123abcd';

  interface Setup {
    live?: string;
    dnsAnswer?: string;
    released?: string[];
    address?: string;
    /** The address of Argo CD's own Gateway. */
    argocdAddress?: string;
    /** What the nameserver says for Argo CD's name. */
    argocdDnsAnswer?: string;
    /** Network name -> backend groups on it. */
    negs?: Record<string, string>;
    reachable?: boolean;
    lookupFails?: string;
    protection?: 'true' | 'false' | 'gone';
    /** Creation failed, so Terraform would replace the cluster. */
    tainted?: boolean;
    /** What a plan of the whole folder would still create. */
    pending?: string[];
    unprotect?: { address: string; change: { actions: string[] } }[];
    /** Argo CD on the cluster: its application deletes, or does not; or nobody can tell. */
    argocd?: 'installed' | 'stuck' | 'none' | 'unreadable';
  }

  function setup({
    live = OTHER,
    dnsAnswer = '192.0.2.1',
    released = [OTHER],
    address = '192.0.2.2 RESERVED',
    argocdAddress = '192.0.2.12 RESERVED',
    argocdDnsAnswer = '',
    negs = {},
    reachable = true,
    lookupFails = 'nothing',
    protection = 'true',
    tainted = false,
    pending = [],
    unprotect = [{ address: 'google_container_cluster.this', change: { actions: ['update'] } }],
    argocd = 'none',
  }: Setup = {}) {
    for (const name of released) mkdirSync(path.join(dir, 'clusters', name), { recursive: true });
    mkdirSync(path.join(dir, 'clusters'), { recursive: true });
    const resources =
      protection === 'gone' ? [] : [{ address: 'google_container_cluster.this', tainted, values: { deletion_protection: protection === 'true' } }];
    writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ values: { root_module: { resources } } }));
    // Like Terraform: -target leaves out what the rest of the folder needs, and
    // a tainted cluster is replaced until it is untainted.
    const creates = pending.map((address) => ({ address, change: { actions: ['create'] } }));
    const replaced = [{ address: 'google_container_cluster.this', change: { actions: ['delete', 'create'] } }];
    writeFileSync(path.join(dir, 'targeted.json'), JSON.stringify({ resource_changes: unprotect }));
    writeFileSync(path.join(dir, 'whole.json'), JSON.stringify({ resource_changes: [...unprotect, ...creates] }));
    writeFileSync(path.join(dir, 'tainted.json'), JSON.stringify({ resource_changes: replaced }));
    if (tainted) writeFileSync(path.join(dir, 'is-tainted'), '');
    stub(
      'terraform',
      `echo "data-dir \${TF_DATA_DIR:-none}" >> "$CALLS"
case "$*" in
  *"output -raw live_cluster"*) ${live ? `echo -n ${live}` : 'exit 1'} ;;
  *"output -raw dns_live"*) echo -n true ;;
  *" untaint "*"google_container_cluster.this"*) rm -f "${dir}/is-tainted" ;;
  *" plan "*)
    kind=whole
    case "$*" in *"-target=google_container_cluster.this"*) kind=targeted ;; esac
    [ ! -f "${dir}/is-tainted" ] || kind=tainted
    cp "${dir}/$kind.json" "${dir}/plan.json" ;;
  *"show -json "*) cat "${path.join(dir, 'plan.json')}" ;;
  *"show -json") cat "${path.join(dir, 'state.json')}" ;;
esac
exit 0`,
    );
    // Like Google: the list is filtered by the network and name it was asked for.
    stub(
      'gcloud',
      `case "$*" in *"${lookupFails}"*) echo "ERROR: PERMISSION_DENIED" >&2; exit 1 ;; esac
case "$*" in
  *"get-credentials"*) ${reachable ? 'echo credentials > "$KUBECONFIG"' : 'exit 1'} ;;
  *"addresses list"*"name=${NAME}-api"*) echo "${address}" ;;
  *"addresses list"*"name=${NAME}-argocd"*) echo "${argocdAddress}" ;;
${Object.entries(negs).map(([network, neg]) => `  *"network-endpoint-groups list"*'network~/${network}$'*) echo "${neg}" ;;`).join('\n')}
esac
exit 0`,
    );
    stub(
      'kubectl',
      `case "$*" in
  "get crd applications.argoproj.io"*)
    case ${argocd} in
      none) ;;
      unreadable) echo "Error: Forbidden" >&2; exit 1 ;;
      *) echo customresourcedefinition.apiextensions.k8s.io/applications.argoproj.io ;;
    esac ;;
  "delete applications.argoproj.io"*) [ ${argocd} != stuck ] || { echo "timed out" >&2; exit 1; } ;;
esac
exit 0`,
    );
    stub('dig', `case "$*" in *" NS "*) echo ns-1.awsdns-01.org. ;; *argocd.cashight.nghuy.link*) echo "${argocdDnsAnswer}" ;; *) echo "${dnsAnswer}" ;; esac`);
  }

  const seams = () => ({ CLUSTERS_DIR: path.join(dir, 'clusters'), POLL_SECONDS: '0', LB_TIMEOUT_SECONDS: '0' });
  const deleteLb = () => run('delete-load-balancer.sh', [NAME], seams());
  const deleteCluster = () => run('delete-cluster.sh', [`destroy ${NAME}`], seams());
  const both = [
    ['delete-load-balancer.sh', deleteLb],
    ['delete-cluster.sh', deleteCluster],
  ] as const;
  const terraform = () => recorded().filter((l) => l.startsWith('terraform '));
  const changed = () => recorded().filter((l) => l.startsWith('kubectl') || (l.startsWith('terraform') && / (plan|apply) /.test(l)));

  describe.each(both)('%s', (_name, go) => {
    const refusals: [string, Setup, string][] = [
      ['live_cluster names it', { live: NAME }, 'live'],
      ["the zone's nameserver answers with its address", { dnsAnswer: '192.0.2.2' }, '192.0.2.2'],
      ['the live cluster cannot be read', { live: '' }, 'live_cluster'],
      ["the zone's nameserver does not answer", { dnsAnswer: '' }, 'nameserver'],
      ['its address cannot be looked up', { lookupFails: 'addresses list' }, 'PERMISSION_DENIED'],
      ['a release still deploys to it', { released: [OTHER, NAME] }, 'release'],
    ];
    it.each(refusals)('refuses, before any change, when %s', (_case, overrides, message) => {
      setup(overrides);
      const result = go();
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(message);
      expect(changed()).toEqual([]);
    });

    it.each<[string, Setup, string]>([
      ['its address is in use', { address: '192.0.2.2 IN_USE' }, `${NAME}-api`],
      ['the address of its Argo CD is in use', { argocdAddress: '192.0.2.12 IN_USE' }, `${NAME}-argocd`],
      ['its backends remain', { negs: { [NAME]: NEG } }, NEG],
      ['the backends cannot be listed', { lookupFails: 'network-endpoint-groups list' }, 'PERMISSION_DENIED'],
    ])('stops while %s', (_case, overrides, message) => {
      setup(overrides);
      const result = go();
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(message);
      expect(terraform().some((l) => / (plan|apply) /.test(l))).toBe(false);
    });

    it("ignores the other cluster's backends", () => {
      setup({ negs: { [OTHER]: NEG } });
      const result = go();
      expect(result.status, result.stderr).toBe(0);
    });
  });

  it('delete-load-balancer.sh deletes the Gateway through credentials of its own, and runs no Terraform change', () => {
    setup();
    const result = deleteLb();
    expect(result.status, result.stderr).toBe(0);
    const log = recorded();
    expect(log.some((l) => l.includes(`get-credentials ${NAME} `))).toBe(true);
    expect(log.some((l) => l.startsWith('kubectl delete -n cashight') && l.includes('gateways.gateway.networking.k8s.io'))).toBe(true);
    expect(terraform().some((l) => / (plan|apply) /.test(l))).toBe(false);
  });

  it("delete-load-balancer.sh refuses while Argo CD's name points at the cluster", () => {
    setup({ argocd: 'installed', argocdDnsAnswer: '192.0.2.12' });
    const result = deleteLb();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('argocd.cashight.nghuy.link still points at');
    expect(recorded().some((l) => l.startsWith('kubectl delete'))).toBe(false);
  });

  it("delete-load-balancer.sh goes on when Argo CD's name points at another cluster", () => {
    setup({ argocd: 'installed', argocdDnsAnswer: '192.0.2.13' });
    expect(deleteLb().status).toBe(0);
  });

  // The policy last: without it, Argo CD would be open until the load balancer is gone.
  it("delete-load-balancer.sh deletes Argo CD's entry point, its sign-in last, and looks for its backends", () => {
    setup({ argocd: 'installed' });
    const result = deleteLb();
    expect(result.status, result.stderr).toBe(0);
    const log = recorded();
    const at = (...parts: string[]) => log.findIndex((l) => l.startsWith('kubectl delete') && parts.every((p) => l.includes(p)));
    const door = at('-n argocd', 'gateways.gateway.networking.k8s.io', 'httproutes.gateway.networking.k8s.io', '--wait=true');
    const rest = at('-n argocd', 'gcpbackendpolicies.networking.gke.io');
    const service = at('-n argocd', 'service argocd-server');
    expect(at('applications.argoproj.io')).toBeLessThan(door);
    expect(door).toBeGreaterThanOrEqual(0);
    expect(log[door]).not.toContain('gcpbackendpolicies');
    expect(rest).toBeGreaterThan(door);
    expect(service).toBeGreaterThan(door);
    expect(log.some((l) => l.includes('network-endpoint-groups list') && l.includes('-argocd-argocd-server-'))).toBe(true);
  });

  describe('delete-load-balancer.sh and Argo CD', () => {
    const at = (fragment: string) => recorded().findIndex((l) => l.startsWith('kubectl delete') && l.includes(fragment));

    // Self-heal would create the Gateway again while it is being deleted.
    it('deletes the application before the Gateway', () => {
      setup({ argocd: 'installed' });
      const result = deleteLb();
      expect(result.status, result.stderr).toBe(0);
      expect(at('applications.argoproj.io cashight -n argocd')).toBeGreaterThanOrEqual(0);
      expect(at('gateways.gateway')).toBeGreaterThan(at('applications.argoproj.io'));
    });

    it('carries on when the cluster has no Argo CD', () => {
      setup({ argocd: 'none' });
      const result = deleteLb();
      expect(result.status, result.stderr).toBe(0);
      expect(at('applications.argoproj.io')).toBe(-1);
      expect(at('gateways.gateway')).toBeGreaterThanOrEqual(0);
    });

    it.each(['stuck', 'unreadable'] as const)('leaves the Gateway alone when the application is %s', (argocd) => {
      setup({ argocd });
      const result = deleteLb();
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('Argo CD');
      expect(at('gateways.gateway')).toBe(-1);
    });
  });

  it('delete-load-balancer.sh carries on when the cluster and its address are gone', () => {
    setup({ reachable: false, address: '' });
    const result = deleteLb();
    expect(result.status, result.stderr).toBe(0);
    expect(recorded().some((l) => l.startsWith('kubectl'))).toBe(false);
  });

  it.each([[[]], [['cashight']], [['../gke']], [[NAME, 'now']]])('delete-load-balancer.sh refuses the arguments %j', (args) => {
    setup();
    expect(run('delete-load-balancer.sh', args, seams()).status).toBe(1);
    expect(recorded()).toEqual([]);
  });

  it.each([[[]], [[NAME]], [['destroy cashight']], [[`destroy ${NAME} now`]], [['destroy', NAME]]])(
    'delete-cluster.sh refuses the arguments %j',
    (args) => {
      setup();
      const result = run('delete-cluster.sh', args, seams());
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('"destroy <cluster_name>"');
      expect(recorded()).toEqual([]);
    },
  );

  it('delete-cluster.sh refuses the first cluster, which has no state of its own', () => {
    setup({ live: NAME, released: [NAME] });
    const result = run('delete-cluster.sh', [`destroy ${OTHER}`], seams());
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`${OTHER}.tfvars`);
    expect(recorded()).toEqual([]);
  });

  it('delete-cluster.sh lifts protection in its own apply, then destroys one state only', () => {
    setup();
    const result = deleteCluster();
    expect(result.status, result.stderr).toBe(0);
    const log = recorded();
    const at = (predicate: (l: string) => boolean) => log.findIndex(predicate);
    const steps = [
      at((l) => l.startsWith('kubectl delete')),
      at((l) => l.startsWith('terraform') && l.includes(' init ') && l.includes(`-backend-config=key=cashight/cluster/${NAME}/terraform.tfstate`)),
      at((l) => l.startsWith('terraform') && l.includes(' plan ') && !l.includes('-destroy') && l.includes('-var deletion_protection=false')),
      at((l) => l.startsWith('terraform') && l.includes(' apply ') && l.includes('unprotect')),
      at((l) => l.startsWith('terraform') && l.includes(' plan ') && l.includes('-destroy')),
      at((l) => l.startsWith('terraform') && l.includes(' apply ') && l.includes('destroy.tfplan')),
    ];
    expect(steps.every((i) => i >= 0), JSON.stringify(steps)).toBe(true);
    expect([...steps].sort((a, b) => a - b)).toEqual(steps);
    // terraform/gke is only read, to learn which cluster is live.
    const elsewhere = terraform().filter((l) => !l.includes('-chdir=terraform/cluster '));
    expect(elsewhere.every((l) => /-chdir=terraform\/gke (init|output) /.test(l)), elsewhere.join('\n')).toBe(true);
    const changes = log.flatMap((l, i) => (l.startsWith('terraform') && / (plan|apply) /.test(l) ? [log[i + 1]] : []));
    expect(changes).toHaveLength(4);
    expect(changes.every((l) => l.endsWith(`/terraform/cluster/.terraform-clusters/${NAME}`))).toBe(true);
  });

  it('delete-cluster.sh stops when lifting protection would change anything else', () => {
    setup({ unprotect: [{ address: 'google_compute_network.this', change: { actions: ['create'] } }] });
    const result = deleteCluster();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('create google_compute_network.this');
    expect(terraform().some((l) => / apply /.test(l))).toBe(false);
  });

  it.each<[string, Setup]>([
    ['later resources were never made', { pending: ['kubernetes_namespace_v1.cashight'] }],
    ['creating the cluster itself failed', { tainted: true }],
  ])('delete-cluster.sh deletes a half-built cluster when %s', (_case, overrides) => {
    setup(overrides);
    const result = deleteCluster();
    expect(result.status, result.stderr).toBe(0);
    expect(terraform().filter((l) => / apply /.test(l))).toHaveLength(2);
  });

  // Planning without -destroy would create again what is already gone.
  it.each(['false', 'gone'] as const)('delete-cluster.sh finishes a destroy that stopped halfway (protection: %s)', (protection) => {
    setup({ protection });
    const result = deleteCluster();
    expect(result.status, result.stderr).toBe(0);
    expect(terraform().filter((l) => / plan /.test(l))).toEqual([expect.stringContaining('-destroy')]);
  });
});
