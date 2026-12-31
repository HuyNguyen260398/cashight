import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// .github/workflows/gke-release.yaml, which releases the GKE stack
// (cashight.nghuy.link) from main, and the shared
// rollback script it relies on.
const root = path.resolve(__dirname, '../..');
const workflowFile = path.join(root, '.github/workflows/gke-release.yaml');
const rollback = path.join(root, 'scripts/gke/rollback.sh');

interface Step {
  name?: string;
  id?: string;
  uses?: string;
  run?: string;
  if?: string;
  with?: Record<string, unknown>;
  env?: Record<string, string>;
  'continue-on-error'?: boolean;
}
interface Job {
  name?: string;
  if?: string;
  needs?: string | string[];
  environment?: unknown;
  permissions?: Record<string, string>;
  env?: Record<string, string>;
  steps: Step[];
}
interface Workflow {
  on: { push?: { branches: string[]; paths: string[] }; workflow_dispatch?: unknown } & Record<string, unknown>;
  concurrency: unknown;
  permissions?: Record<string, string>;
  env: Record<string, string>;
  jobs: Record<string, Job>;
}

function workflow(): Workflow {
  const out = spawnSync('yq', ['-o=json', '.', workflowFile], { encoding: 'utf8' });
  expect(out.status, out.stderr).toBe(0);
  return JSON.parse(out.stdout) as Workflow;
}
const text = () => readFileSync(workflowFile, 'utf8');
const stepIndex = (steps: Step[], fragment: string) =>
  steps.findIndex((s) => (s.run ?? '').includes(fragment) || (s.uses ?? '').includes(fragment));

describe('gke-release workflow', () => {
  it('runs on pushes to main and on dispatch, nothing else', () => {
    const { on } = workflow();
    expect(Object.keys(on).sort()).toEqual(['push', 'workflow_dispatch']);
    expect(on.push!.branches).toEqual(['main']);
    // Only a manual start can be a drill, and only when asked.
    expect(on.workflow_dispatch).toEqual({ inputs: { drill: { description: expect.any(String), type: 'boolean', default: false } } });
    expect(on.push!.paths).toEqual(
      expect.arrayContaining([
        'backend/**',
        'packages/**',
        'app/**',
        'Dockerfile',
        'deploy/gke/**',
        'scripts/gke/**',
        '.github/workflows/gke-release.yaml',
      ]),
    );
  });

  it('runs one release at a time without cancelling one in progress', () => {
    expect(workflow().concurrency).toEqual({ group: 'gke-release', 'cancel-in-progress': false });
  });

  it('has no job gated on a repository variable and no environment', () => {
    const { jobs } = workflow();
    expect(Object.keys(jobs).sort()).toEqual(['deploy', 'image', 'spa']);
    for (const [name, job] of Object.entries(jobs)) {
      expect(job.if ?? '', name).not.toContain('vars.');
      // `environment:` changes the OIDC subject and breaks the AWS role trust.
      expect(job.environment, name).toBeUndefined();
    }
  });

  it('asks only for an OIDC token, and may write to the repository only where it records the release', () => {
    const { permissions, jobs } = workflow();
    expect(permissions).toEqual({ contents: 'read' });
    for (const [name, job] of Object.entries(jobs)) {
      expect(job.permissions, name).toEqual({ 'id-token': 'write', contents: name === 'deploy' ? 'write' : 'read' });
    }
  });

  it('targets only the GKE stack: no retired hostname, resource or variable', () => {
    const body = text();
    expect(body).not.toContain('cashight-v2.nghuy.link');
    const v2Names = body.replace(/docs\/superpowers\/[\w./-]+/g, '').match(/cashight-v2[-a-z0-9.]*/g) ?? [];
    expect(v2Names).toEqual([]);
    // v1's sign-in client does not allow these origins.
    expect(body).not.toContain('vars.COGNITO_SPA_CLIENT_ID');
    expect(body).not.toMatch(/vars\.V2/);
    expect(workflow().env).toMatchObject({
      API_URL: 'https://api.cashight.nghuy.link',
      APP_URL: 'https://cashight.nghuy.link',
      OVERLAY: 'deploy/gke/base',
    });
  });

  it('uses keyless credentials only: no secrets.* anywhere', () => {
    expect(text()).not.toMatch(/secrets\./);
  });

  it('pins every action to a full commit SHA', () => {
    const uses = Object.values(workflow().jobs)
      .flatMap((job) => job.steps)
      .map((s) => s.uses)
      .filter((u): u is string => Boolean(u));
    expect(uses.length).toBeGreaterThan(0);
    for (const u of uses) {
      expect(u).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
    }
  });

  it('authenticates to Google through workload identity with the CI service account', () => {
    for (const name of ['image', 'deploy']) {
      const auth = workflow().jobs[name].steps.find((s) => s.uses?.startsWith('google-github-actions/auth@'));
      expect(auth?.with, name).toEqual({
        workload_identity_provider: '${{ vars.GKE_WIF_PROVIDER }}',
        service_account: '${{ vars.GKE_CI_SERVICE_ACCOUNT }}',
      });
    }
  });

  it('assumes the GKE CI role for AWS, never another role', () => {
    const roles = Object.values(workflow().jobs)
      .flatMap((job) => job.steps)
      .filter((s) => s.uses?.startsWith('aws-actions/configure-aws-credentials@'))
      .map((s) => s.with?.['role-to-assume']);
    expect(roles.length).toBe(2);
    expect(new Set(roles)).toEqual(new Set(['${{ vars.GKE_AWS_CI_ROLE_ARN }}']));
  });

  it('builds an amd64 image without provenance into Artifact Registry and reuses an existing tag', () => {
    const { image } = workflow().jobs;
    const build = image.steps.find((s) => s.run?.includes('docker build'));
    expect(build?.run).toContain('--platform linux/amd64');
    expect(build?.run).toContain('--provenance=false');
    expect(build?.run).toContain('gcloud artifacts docker images describe');
    expect(image.env?.REPOSITORY).toBe('${{ vars.GKE_ARTIFACT_REPOSITORY }}/cashight-backend');
    expect(image.env?.TAG).toBe('${{ github.sha }}-amd64');
    expect(stepIndex(image.steps, 'gcloud auth configure-docker asia-southeast1-docker.pkg.dev')).toBeGreaterThan(-1);
  });

  it('names no cluster: the folders in deploy/gke/clusters do', () => {
    const body = text().replace(/docs\/superpowers\/\S+/g, '');
    expect(body.match(/cashight-(?:\w+-)?gke[-\w]*/g)).toEqual(['cashight-gke-github-ci']);
    expect(workflow().jobs.deploy.name).toBe('Deploy and verify (every cluster)');
  });

  it('installs the plugin kubectl signs in with', () => {
    const steps = workflow().jobs.deploy.steps;
    const setup = steps.find((s) => s.uses?.startsWith('google-github-actions/setup-gcloud@'));
    expect(setup?.with).toEqual({ install_components: 'gke-gcloud-auth-plugin' });
  });

  it('records, deploys the workers, pins, and releases to every cluster, in that order', () => {
    const steps = workflow().jobs.deploy.steps;
    const order = [
      'google-github-actions/setup-gcloud@',
      'release-clusters.sh record',
      'scripts/gke/deploy-workers.sh',
      'pin-image.sh',
      'mint-smoke-token.sh',
      'release-clusters.sh deploy',
      'release-clusters.sh rollback',
      'scripts/gke/rollback.sh',
    ].map((f) => stepIndex(steps, f));
    expect(order.every((i) => i >= 0), JSON.stringify(order)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('pins the Artifact Registry image and versions the release in one step', () => {
    const pin = workflow().jobs.deploy.steps.find((s) => s.run?.includes('pin-image.sh'));
    expect(pin?.run).toContain('version-release.sh');
    expect(workflow().jobs.deploy.env?.REPOSITORY).toBe('${{ vars.GKE_ARTIFACT_REPOSITORY }}/cashight-backend');
  });

  it('runs only the API checks, signed in, on each cluster', () => {
    const steps = workflow().jobs.deploy.steps;
    const deploy = steps[stepIndex(steps, 'release-clusters.sh deploy')];
    const token = steps[stepIndex(steps, 'mint-smoke-token.sh')];
    // The web app is checked in the spa job, after its upload.
    // release-clusters.sh sets the scope, the address and the cost check.
    expect(deploy.env).toEqual({
      SMOKE_NATIVE_ACCESS_TOKEN: `\${{ steps.${token.id}.outputs.token }}`,
      SMOKE_REQUIRE_NATIVE_AUTH: 'true',
      SMOKE_EXPECT_AI_SUMMARY_DISABLED: 'true',
      GITHUB_TOKEN: '${{ github.token }}',
      RELEASE_DRILL: "${{ inputs.drill && github.run_id || '' }}",
    });
  });

  // A changed route hostname takes minutes to reach every Google front end;
  // the smoke tests start only after a minute of steady answers.
  it('waits for a minute of steady answers from the new revision, for up to 10 minutes', () => {
    const script = readFileSync(path.join(root, 'scripts/gke/release-clusters.sh'), 'utf8');
    expect(script).toContain('STABLE_CHECKS:-12');
    expect(script).toContain('HEALTH_TIMEOUT:-600');
  });

  it('on any failure restores every cluster, then the Lambdas, even when the first of the two fails', () => {
    const steps = workflow().jobs.deploy.steps;
    const clusters = steps[stepIndex(steps, 'release-clusters.sh rollback')];
    const lambdas = steps[stepIndex(steps, 'scripts/gke/rollback.sh')];
    expect([clusters.if, lambdas.if]).toEqual(['failure()', 'failure()']);
    const recorded = steps[stepIndex(steps, 'scripts/gke/deploy-workers.sh')].run!.match(/dist\/lambdas (\S+)/)![1];
    expect(lambdas.run).toContain(`rollback.sh ${recorded}`);
  });

  // Argo CD is the only one that changes the cluster.
  it('changes nothing on a cluster itself', () => {
    const scripts = ['release-clusters.sh', 'rollback.sh', 'deploy-branch.sh', 'wait-argocd.sh', 'wait-revision.sh', 'pin-image.sh', 'version-release.sh', 'api-endpoint.sh', 'cluster-credentials.sh'];
    for (const body of [text(), ...scripts.map((name) => readFileSync(path.join(root, 'scripts/gke', name), 'utf8'))]) {
      const code = body.replace(/^\s*#.*$/gm, '');
      expect(code).not.toMatch(/kubectl\s+(apply|create|delete|patch|replace|scale|annotate|edit|rollout\s+(undo|restart))/);
    }
    for (const gone of ['record-revision.sh', 'prune-config.sh']) {
      expect(existsSync(path.join(root, 'scripts/gke', gone)), gone).toBe(false);
      expect(text()).not.toContain(gone);
    }
  });

  it('deploys the SPA only after the API checks, with the main origins and the dedicated client', () => {
    const { spa } = workflow().jobs;
    expect(spa.name).toBe('Frontend (cashight.nghuy.link)');
    expect([spa.needs].flat()).toContain('deploy');
    const build = spa.steps.find((s) => s.env && 'NEXT_PUBLIC_API_BASE_URL' in s.env);
    expect(build?.env).toMatchObject({
      NEXT_PUBLIC_API_BASE_URL: 'https://api.cashight.nghuy.link',
      NEXT_PUBLIC_APP_ORIGIN: 'https://cashight.nghuy.link',
      NEXT_PUBLIC_ENABLE_GCP_COST_EXPLORER: "${{ vars.NEXT_PUBLIC_ENABLE_GCP_COST_EXPLORER || 'false' }}",
      NEXT_PUBLIC_ENABLE_AI_SUMMARY: 'false',
      NEXT_PUBLIC_COGNITO_AUTHORITY: '${{ vars.COGNITO_AUTHORITY }}',
      NEXT_PUBLIC_COGNITO_CLIENT_ID: '${{ vars.GKE_COGNITO_SPA_CLIENT_ID }}',
    });
    expect(stepIndex(spa.steps, 'verify-static-export.mjs')).toBeGreaterThan(-1);
    const deploy = spa.steps.find((s) => s.run?.includes('deploy-frontend.mjs'));
    expect(deploy?.env).toEqual({
      FRONTEND_BUCKET: '${{ vars.GKE_FRONTEND_BUCKET }}',
      CLOUDFRONT_DISTRIBUTION_ID: '${{ vars.GKE_CLOUDFRONT_DISTRIBUTION_ID }}',
    });
  });

  it('checks the web app after uploading it, through the distribution until DNS exists', () => {
    const steps = workflow().jobs.spa.steps;
    const upload = stepIndex(steps, 'deploy-frontend.mjs');
    const smoke = stepIndex(steps, 'smoke-serverless.mjs');
    expect(upload).toBeGreaterThan(-1);
    expect(smoke).toBeGreaterThan(upload);
    const endpoint = steps.find((s) => s.env?.CLOUDFRONT_DOMAIN);
    expect(endpoint?.env?.CLOUDFRONT_DOMAIN).toBe('${{ vars.GKE_CLOUDFRONT_DOMAIN }}');
    expect(steps[smoke].env).toEqual({
      SMOKE_SCOPE: 'app',
      SMOKE_APP_CONNECT_TO: `\${{ steps.${endpoint!.id}.outputs.connect_to }}`,
    });
  });

  // A workflow of its own: switch-cluster.sh and go-live.sh want a green
  // release, and Argo CD's name must not be able to block them.
  it('is followed by the outside check of the sign-in, in a workflow without rights', () => {
    const out = spawnSync('yq', ['-o=json', '.', path.join(path.dirname(workflowFile), 'argocd-access.yaml')], { encoding: 'utf8' });
    expect(out.status, out.stderr).toBe(0);
    const access = JSON.parse(out.stdout);
    expect(access.on).toEqual({ workflow_run: { workflows: ['GKE Release'], types: ['completed'], branches: ['main'] }, workflow_dispatch: null });
    expect(text()).toMatch(/^name: GKE Release$/m);
    expect(text()).not.toContain('check-argocd-access');
    expect(access.permissions).toEqual({ contents: 'read' });
    const [job] = Object.values(access.jobs) as Job[];
    expect(job.permissions).toBeUndefined();
    const check = job.steps[stepIndex(job.steps, 'check-argocd-access.sh')];
    expect(check['continue-on-error']).toBeUndefined();
    expect(JSON.stringify(access)).not.toMatch(/secrets\.|auth@|configure-aws/);
  });

  it('pushes to git only through deploy-branch.sh, in the two steps that hold the write token', () => {
    expect(text()).not.toContain('git push');
    const steps = workflow().jobs.deploy.steps;
    const deploy = steps[stepIndex(steps, 'release-clusters.sh deploy')];
    const goBack = steps[stepIndex(steps, 'release-clusters.sh rollback')];
    expect(deploy['continue-on-error']).toBeUndefined();
    expect(deploy.if).toBeUndefined();
    // Installs, builds and downloads run in this job too.
    expect(steps.find((s: { uses?: string }) => s.uses?.startsWith('actions/checkout@'))?.with).toEqual({ 'persist-credentials': false });
    const holders = steps.filter((s: object) => /github\.token|GITHUB_TOKEN/.test(JSON.stringify(s)));
    expect(holders).toEqual([deploy, goBack]);
    const release = readFileSync(path.join(root, 'scripts/gke/release-clusters.sh'), 'utf8');
    expect(release).toContain('scripts/gke/deploy-branch.sh');
    expect(release).not.toContain('git push');
  });
});

// ── rollback.sh with the GKE stack's workers ─────────────────────────────────

describe('rollback.sh (cashight-gcp workers)', () => {
  let dir: string;
  let calls: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'gke-release-'));
    mkdirSync(path.join(dir, 'bin'));
    calls = path.join(dir, 'calls.log');
    writeFileSync(calls, '');
    for (const [name, body] of [
      ['kubectl', 'case "$*" in *"get deployment"*) echo 5 ;; esac; exit 0'],
      ['aws', 'exit 0'],
    ]) {
      const file = path.join(dir, 'bin', name);
      writeFileSync(file, `#!/usr/bin/env bash\necho "${name} $*" >> "$CALLS"\n${body}\n`);
      chmodSync(file, 0o755);
    }
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('restores the cashight-gcp live aliases deploy-workers.sh recorded, and fails', () => {
    const state = path.join(dir, 'state');
    writeFileSync(state, 'cashight-gcp-parser-worker=1\ncashight-gcp-invoice-parser-worker=1\n');
    const result = spawnSync('bash', [rollback, state], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, PATH: `${path.join(dir, 'bin')}:${process.env.PATH}`, CALLS: calls },
    });
    expect(result.status).toBe(1);
    const log = readFileSync(calls, 'utf8');
    expect(log).not.toContain('kubectl');
    expect(log).toContain('update-alias --function-name cashight-gcp-parser-worker --name live --function-version 1');
    expect(log).toContain('update-alias --function-name cashight-gcp-invoice-parser-worker --name live --function-version 1');
  });

  it('also restores the shared auth guard, and no other function', () => {
    const state = path.join(dir, 'state');
    writeFileSync(state, 'cashight-auth-guard=7\ncashight-statements-api=9\ncashight-old-parser-worker=3\n');
    const result = spawnSync('bash', [rollback, state], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, PATH: `${path.join(dir, 'bin')}:${process.env.PATH}`, CALLS: calls },
    });
    expect(result.status).toBe(1);
    const log = readFileSync(calls, 'utf8');
    expect(log).toContain('update-alias --function-name cashight-auth-guard --name live --function-version 7');
    expect(log).not.toContain('cashight-statements-api');
    expect(log).not.toContain('cashight-old-parser-worker');
  });
});
