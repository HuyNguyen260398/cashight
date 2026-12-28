import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// scripts/gke/*.sh with stub CLIs first on PATH. Every stub appends
// "<tool> <args>" to $CALLS.
const root = path.resolve(__dirname, '../..');
const bootstrap = path.join(root, 'scripts/gke/bootstrap-project.sh');
const apiEndpoint = path.join(root, 'scripts/gke/api-endpoint.sh');
const teardown = path.join(root, 'scripts/gke/teardown.sh');
const goLive = path.join(root, 'scripts/gke/go-live.sh');
const deployWorkers = path.join(root, 'scripts/gke/deploy-workers.sh');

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
  dir = mkdtempSync(path.join(tmpdir(), 'gke-scripts-'));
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

const API_HOST = 'api.cashight.nghuy.link';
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
    for (const args of [[], ['destroy cashight'], ['destroy cashight-v2-gke now']]) {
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

  it('removes the load balancer, waits for its leftovers, lifts protection, then destroys terraform/gke only', () => {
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
    // Only terraform/gke: the data root and the workers are never touched.
    expect(terraformCalls().every((l) => /-chdir=terraform\/gke( |$)/.test(l))).toBe(true);
    expect(log.some((l) => /terraform\/(data|workers|shared|monitoring)/.test(l))).toBe(false);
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

describe('go-live.sh', () => {
  const STATIC_IP = '203.0.113.10';
  const ORIGIN = 'https://cashight.nghuy.link';
  const CREATES = [
    'aws_route53_record.api[0]',
    'aws_route53_record.app["A"]',
    'aws_route53_record.app["AAAA"]',
    'google_monitoring_uptime_check_config.api[0]',
    'google_monitoring_notification_channel.email[0]',
    'google_monitoring_alert_policy.api_down[0]',
    'google_monitoring_alert_policy.gke["pod-restarting"]',
    'google_monitoring_alert_policy.gke["memory-high"]',
    'google_monitoring_alert_policy.gke["api-5xx"]',
  ];
  let tfvars: string;

  type Setup = {
    dnsLive?: string;
    liveCluster?: string;
    certState?: string;
    health?: string | null;
    lastRun?: string;
    indexHtml?: boolean;
    urls?: unknown;
    records?: string;
    planChanges?: { actions: string[]; address: string }[];
    cors?: Record<string, string[] | null>;
    resolves?: boolean;
    apiResolvesTo?: string;
    appStatus?: string;
    uptimeListed?: boolean;
  };

  function setup({
    dnsLive = 'false',
    liveCluster = 'cashight-v2-gke',
    certState = 'ACTIVE',
    health = '{"status":"ok","revision":"55cb7444"}',
    lastRun = 'completed success',
    indexHtml = true,
    urls = [[`${ORIGIN}/auth/callback/`], [`${ORIGIN}/signin/`]],
    records = '',
    planChanges = CREATES.map((address) => ({ actions: ['create'], address })),
    cors = {
      'cashight-gcp-uploads-111122223333': [ORIGIN],
      'cashight-gcp-cost-exports-111122223333': [ORIGIN, ORIGIN],
    },
    resolves = true,
    apiResolvesTo = STATIC_IP,
    appStatus = '200',
    uptimeListed = true,
  }: Setup = {}) {
    const planJson = path.join(dir, 'plan.json');
    writeFileSync(
      planJson,
      JSON.stringify({
        resource_changes: [
          { address: 'aws_route53_record.cert_authorization', change: { actions: ['no-op'] } },
          ...planChanges.map((c) => ({ address: c.address, change: { actions: c.actions } })),
        ],
        planned_values: {
          outputs: {
            uploads_bucket: { value: 'cashight-gcp-uploads-111122223333' },
            cost_exports_bucket: { value: 'cashight-gcp-cost-exports-111122223333' },
          },
        },
      }),
    );
    stub(
      'terraform',
      `case "$*" in
  *"output -raw dns_live"*) echo -n "${dnsLive}" ;;
  *"output -raw project_id"*) echo -n cashight ;;
  *"output -raw live_cluster"*) echo -n ${liveCluster} ;;
  *"output -raw frontend_bucket"*) echo -n cashight-gcp-frontend-111122223333 ;;
  *"output -raw cognito_user_pool_id"*) echo -n ap-southeast-1_TEST ;;
  *"output -raw gcp_spa_client_id"*) echo -n gcpclient ;;
  *"show -json"*) cat "${planJson}" ;;
esac
exit 0`,
    );
    stub(
      'gcloud',
      `case "$*" in
  *"certificate-manager certificates describe"*) echo "${certState}" ;;
  *"compute addresses describe ${liveCluster}-api --global"*) echo ${STATIC_IP} ;;
  *"monitoring uptime list-configs"*) ${uptimeListed ? 'echo cashight-gcp-api-health' : 'true'} ;;
esac
exit 0`,
    );
    stub(
      'curl',
      `case "$*" in
  *"/health"*) ${health === null ? 'exit 22' : `echo '${health}'`} ;;
  *) echo -n "${appStatus}" ;;
esac
exit 0`,
    );
    stub('gh', `echo "${lastRun}"`);
    const corsCases = Object.entries(cors)
      .map(([b, o]) => `  *"get-bucket-cors --bucket ${b} "*) ${o === null ? 'exit 254' : `echo '${JSON.stringify(o)}'`} ;;`)
      .join('\n');
    stub(
      'aws',
      `case "$*" in
  *"s3api head-object"*) exit ${indexHtml ? 0 : 254} ;;
  *"cognito-idp describe-user-pool-client"*) echo '${JSON.stringify(urls)}' ;;
  *"route53 list-hosted-zones-by-name"*) echo /hostedzone/ZTEST ;;
  *"route53 list-resource-record-sets"*) echo -n "${records}" ;;
${corsCases}
esac
exit 0`,
    );
    stub(
      'dig',
      `case "$*" in
  *" NS nghuy.link"*) echo ns-1.awsdns-01.org. ;;
  *"A api.cashight.nghuy.link"*) ${resolves ? `echo ${apiResolvesTo}` : 'true'} ;;
  *"A cashight.nghuy.link"*) ${resolves ? 'echo 198.51.100.7' : 'true'} ;;
esac
exit 0`,
    );
    stub('node', 'exit 0');
  }

  const env = (extra: Record<string, string> = {}) => ({
    TFVARS: tfvars,
    POLL_SECONDS: '0',
    AUTHORITATIVE_TIMEOUT_SECONDS: '0',
    RESOLVER_TIMEOUT_SECONDS: '0',
    ...extra,
  });
  const applied = () => recorded().some((l) => l.startsWith('terraform') && / apply /.test(l));
  const tfvarsText = () => readFileSync(tfvars, 'utf8');

  beforeEach(() => {
    tfvars = path.join(dir, 'terraform.tfvars');
    writeFileSync(tfvars, 'project_id = "cashight"\ndns_live   = false\n');
  });

  it('exits 1 with a usage message and no calls on an unknown argument', () => {
    setup();
    const result = run(goLive, ['--now'], env());
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('usage');
    expect(recorded()).toEqual([]);
  });

  it('checks everything, plans only the records and the uptime check, persists dns_live, applies, then verifies through DNS', () => {
    setup();
    const result = run(goLive, [], env());
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    const log = recorded();
    const at = (predicate: (l: string) => boolean) => log.findIndex(predicate);
    const steps = [
      at((l) => l.includes('certificate-manager certificates describe cashight-v2-gke-api-main ')),
      at((l) => l.startsWith('curl') && l.includes(`api.cashight.nghuy.link:443:${STATIC_IP}:443`) && l.includes('/health')),
      at((l) => l.startsWith('gh run list') && l.includes('--branch main')),
      at((l) => l.includes('s3api head-object') && l.includes('--key index.html')),
      at((l) => l.includes('describe-user-pool-client') && l.includes('--client-id gcpclient')),
      at((l) => l.includes('route53 list-resource-record-sets')),
      at((l) => l.startsWith('terraform') && l.includes(' plan ') && l.includes('-var dns_live=true')),
      at((l) => l.includes('get-bucket-cors --bucket cashight-gcp-uploads-111122223333')),
      at((l) => l.includes('get-bucket-cors --bucket cashight-gcp-cost-exports-111122223333')),
      at((l) => l.startsWith('terraform') && / apply /.test(l)),
      at((l) => l.startsWith('dig') && l.includes('@ns-1.awsdns-01.org.')),
      at((l) => l.startsWith('node scripts/smoke-serverless.mjs')),
      at((l) => l.includes('monitoring uptime list-configs')),
    ];
    expect(steps.every((i) => i >= 0)).toBe(true);
    expect([...steps].sort((a, b) => a - b)).toEqual(steps);
    // The saved plan is applied, so what was checked is what is applied.
    expect(log.find((l) => l.startsWith('terraform') && / apply /.test(l))).not.toContain('-var');
    // A later apply.sh keeps the records.
    expect(tfvarsText()).toBe('project_id = "cashight"\ndns_live   = true\n');
    // Only terraform/gke; no repository variables.
    expect(log.filter((l) => l.startsWith('terraform')).every((l) => /-chdir=terraform\/gke( |$)/.test(l))).toBe(true);
    expect(log.some((l) => l.startsWith('gh variable'))).toBe(false);
    expect(log.some((l) => /terraform\/(data|workers|shared|monitoring)/.test(l))).toBe(false);
  });

  it('checks the certificate and address of the live cluster, whichever it is', () => {
    setup({ liveCluster: 'cashight-gke' });
    const result = run(goLive, ['--check'], env());
    expect(result.status, result.stderr).toBe(0);
    expect(recorded().some((l) => l.includes('certificates describe cashight-gke-api '))).toBe(true);
  });

  it('appends dns_live when terraform.tfvars does not set it', () => {
    setup();
    writeFileSync(tfvars, 'project_id = "cashight"\n');
    expect(run(goLive, [], env()).status).toBe(0);
    expect(tfvarsText()).toBe('project_id = "cashight"\ndns_live = true\n');
  });

  it('--check runs every check and the plan, then stops: no apply, terraform.tfvars unchanged', () => {
    setup();
    const result = run(goLive, ['--check'], env());
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('aws_route53_record.app["AAAA"]');
    expect(recorded().some((l) => l.includes('get-bucket-cors'))).toBe(true);
    expect(applied()).toBe(false);
    expect(tfvarsText()).toContain('dns_live   = false');
  });

  const refusals: [string, Setup, string][] = [
    ['the certificate is not ACTIVE', { certState: 'PROVISIONING' }, 'PROVISIONING'],
    ['/health fails through the static IP', { health: null }, '/health'],
    ['/health answers but not ok', { health: '{"status":"degraded"}' }, 'degraded'],
    ['the latest release run is red', { lastRun: 'completed failure' }, 'completed failure'],
    ['index.html is missing', { indexHtml: false }, 'index.html'],
    ['the client has an extra URL', { urls: [[`${ORIGIN}/auth/callback/`, 'https://evil.example/cb'], [`${ORIGIN}/signin/`]] }, 'evil.example'],
    ['a foreign record holds the hostname', { records: 'cashight.nghuy.link.\tCNAME' }, 'CNAME'],
    ['the plan changes more than the records', { planChanges: [{ actions: ['delete', 'create'], address: 'google_container_cluster.this' }] }, 'google_container_cluster.this'],
    ['the plan updates an allowed address instead of creating it', { planChanges: [{ actions: ['update'], address: 'aws_route53_record.api[0]' }] }, 'update aws_route53_record.api[0]'],
    ['a bucket allows another origin', { cors: { 'cashight-gcp-uploads-111122223333': [ORIGIN, 'https://cashight-v2.nghuy.link'], 'cashight-gcp-cost-exports-111122223333': [ORIGIN] } }, 'cashight-v2.nghuy.link'],
    ['a bucket has no CORS rules', { cors: { 'cashight-gcp-uploads-111122223333': [ORIGIN], 'cashight-gcp-cost-exports-111122223333': null } }, 'cashight-gcp-cost-exports-111122223333'],
  ];

  it.each(refusals)('refuses before any change when %s', (_name, overrides, message) => {
    setup(overrides);
    const result = run(goLive, [], env());
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(message);
    expect(applied()).toBe(false);
    expect(tfvarsText()).toContain('dns_live   = false');
  });

  it('accepts its own records when dns_live is already true, and applies nothing when the plan is empty', () => {
    setup({ dnsLive: 'true', records: 'cashight.nghuy.link.\tA', planChanges: [] });
    const result = run(goLive, [], env());
    expect(result.status).toBe(0);
    expect(recorded().some((l) => l.includes('route53 list-resource-record-sets'))).toBe(false);
    expect(applied()).toBe(false);
    expect(recorded().some((l) => l.startsWith('node scripts/smoke-serverless.mjs'))).toBe(true);
  });

  it('fails after the apply when the hostnames never resolve, before the smoke tests', () => {
    setup({ resolves: false });
    const result = run(goLive, [], env());
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('does not resolve');
    expect(applied()).toBe(true);
    expect(recorded().some((l) => l.startsWith('node'))).toBe(false);
  });

  it('fails when the API hostname resolves somewhere other than the static IP', () => {
    setup({ apiResolvesTo: '192.0.2.99' });
    const result = run(goLive, [], env());
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('does not resolve');
    expect(recorded().some((l) => l.startsWith('node'))).toBe(false);
  });

  it('fails when the web app does not answer 200 through DNS', () => {
    setup({ appStatus: '403' });
    const result = run(goLive, [], env());
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('403');
  });

  it('fails when the uptime check is not listed', () => {
    setup({ uptimeListed: false });
    const result = run(goLive, [], env());
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('cashight-gcp-api-health');
  });
});

describe('deploy-workers.sh', () => {
  const FUNCTIONS = ['cashight-gcp-parser-worker', 'cashight-gcp-invoice-parser-worker', 'cashight-auth-guard'];

  function bundles() {
    const dist = path.join(dir, 'dist');
    for (const bundle of ['parser-worker', 'invoice-parser-worker']) {
      mkdirSync(path.join(dist, bundle), { recursive: true });
      writeFileSync(path.join(dist, bundle, 'index.js'), 'exports.handler = async () => {};');
      writeFileSync(path.join(dist, bundle, 'pdf.worker.mjs'), '');
    }
    // The auth guard does not use pdfjs: no pdf.worker.mjs.
    mkdirSync(path.join(dist, 'auth-guard'), { recursive: true });
    writeFileSync(path.join(dist, 'auth-guard', 'index.js'), 'exports.handler = async () => {};');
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

  it('deploys and moves the live alias of exactly the two cashight-gcp workers and the auth guard', () => {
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

  it('refuses before any AWS call when the auth guard bundle is missing', () => {
    stubAws();
    const dist = bundles();
    rmSync(path.join(dist, 'auth-guard', 'index.js'));
    const result = run(deployWorkers, [dist, path.join(dir, 'state')]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('auth-guard/index.js');
    expect(recorded()).toEqual([]);
  });
});
