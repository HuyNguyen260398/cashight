import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// .github/workflows/v2-gke-release.yaml, which releases the GKE stack
// (cashight.nghuy.link) from main, and the shared
// rollback script it relies on.
const root = path.resolve(__dirname, '../..');
const workflowFile = path.join(root, '.github/workflows/v2-gke-release.yaml');
const rollback = path.join(root, 'scripts/v2-minimal/rollback.sh');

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

describe('v2-gke-release workflow', () => {
  it('runs on pushes to main and on dispatch, nothing else', () => {
    const { on } = workflow();
    expect(Object.keys(on).sort()).toEqual(['push', 'workflow_dispatch']);
    expect(on.push!.branches).toEqual(['main']);
    expect(on.workflow_dispatch ?? null).toBeNull();
    expect(on.push!.paths).toEqual(
      expect.arrayContaining([
        'backend/**',
        'packages/**',
        'app/**',
        'Dockerfile',
        'deploy/cashight/overlays/v2-gke/**',
        'scripts/v2-gke/**',
        'scripts/v2-workers/**',
        'scripts/v2-minimal/**',
        '.github/workflows/v2-gke-release.yaml',
      ]),
    );
  });

  it('runs one release at a time without cancelling one in progress', () => {
    expect(workflow().concurrency).toEqual({ group: 'v2-gke-release', 'cancel-in-progress': false });
  });

  it('has no job gated on a repository variable, no environment, and never reads V2_TARGET', () => {
    const { jobs } = workflow();
    expect(Object.keys(jobs).sort()).toEqual(['deploy', 'image', 'spa']);
    for (const [name, job] of Object.entries(jobs)) {
      expect(job.if ?? '', name).not.toContain('vars.');
      // `environment:` changes the OIDC subject and breaks the AWS role trust.
      expect(job.environment, name).toBeUndefined();
    }
    expect(text()).not.toContain('V2_TARGET');
  });

  it('asks only for an OIDC token and read access', () => {
    const { permissions, jobs } = workflow();
    expect(permissions).toEqual({ contents: 'read' });
    for (const [name, job] of Object.entries(jobs)) {
      expect(job.permissions, name).toEqual({ 'id-token': 'write', contents: 'read' });
    }
  });

  it('targets only the GKE stack: no v2 hostname, resource, or v2/minimal variable', () => {
    const body = text();
    expect(body).not.toContain('cashight-v2.nghuy.link');
    const v2Names = body.match(/cashight-v2[-a-z0-9.]*/g) ?? [];
    expect(v2Names.filter((n) => !n.startsWith('cashight-v2-gke'))).toEqual([]);
    for (const variable of ['V2_FRONTEND_BUCKET', 'V2_CLOUDFRONT_DISTRIBUTION_ID', 'V2_CI_ROLE_ARN', 'V2_ECR_REPOSITORY_URL', 'COGNITO_SPA_CLIENT_ID }}']) {
      expect(body, variable).not.toContain(`vars.${variable}`);
    }
    expect(workflow().env).toMatchObject({
      API_URL: 'https://api.cashight.nghuy.link',
      APP_URL: 'https://cashight.nghuy.link',
      OVERLAY: 'deploy/cashight/overlays/v2-gke',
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

  it('connects to the cluster over its DNS endpoint', () => {
    const creds = workflow().jobs.deploy.steps.find((s) => s.uses?.startsWith('google-github-actions/get-gke-credentials@'));
    expect(creds?.with).toEqual({
      cluster_name: 'cashight-v2-gke',
      location: 'asia-southeast1',
      use_dns_based_endpoint: true,
    });
  });

  it('records, deploys the cashight-gcp workers, pins, applies and gates, in that order', () => {
    const steps = workflow().jobs.deploy.steps;
    const order = [
      'google-github-actions/get-gke-credentials@',
      'record-revision.sh',
      'scripts/v2-workers/deploy-workers.sh',
      'pin-image.sh',
      'kubectl apply -k',
      'kubectl rollout status deployment/cashight-api -n cashight --timeout=5m',
      'scripts/v2-gke/api-endpoint.sh',
      'wait-revision.sh',
      'mint-smoke-token.sh',
      'smoke-serverless.mjs',
      'prune-config.sh',
      'rollback.sh',
    ].map((f) => stepIndex(steps, f));
    expect(order.every((i) => i >= 0), JSON.stringify(order)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(text()).not.toContain('scripts/v2-minimal/deploy-workers.sh');
    expect(text()).not.toContain('scripts/v2-minimal/api-endpoint.sh');
  });

  it('pins the Artifact Registry image and versions the release in one step', () => {
    const pin = workflow().jobs.deploy.steps.find((s) => s.run?.includes('pin-image.sh'));
    expect(pin?.run).toContain('version-release.sh');
    expect(workflow().jobs.deploy.env?.REPOSITORY).toBe('${{ vars.GKE_ARTIFACT_REPOSITORY }}/cashight-backend');
  });

  it('checks /health and smoke through the Gateway address until DNS points at it', () => {
    const steps = workflow().jobs.deploy.steps;
    const endpoint = steps[stepIndex(steps, 'scripts/v2-gke/api-endpoint.sh')];
    const output = `steps.${endpoint.id}.outputs.connect_to`;
    expect(steps[stepIndex(steps, 'wait-revision.sh')].env?.CONNECT_TO).toContain(output);
    const smoke = steps[stepIndex(steps, 'smoke-serverless.mjs')];
    expect(smoke.env?.SMOKE_API_CONNECT_TO).toContain(output);
    // The web app is checked in the spa job, after its upload.
    expect(smoke.env?.SMOKE_SCOPE).toBe('api');
    expect(smoke.env?.SMOKE_EXPECT_AI_SUMMARY_DISABLED).toBe('true');
    expect(smoke.env?.SMOKE_REQUIRE_NATIVE_AUTH).toBe('true');
  });

  // A changed route hostname takes minutes to reach every Google front end;
  // the smoke tests start only after a minute of steady answers.
  it('waits for a minute of steady answers from the new revision, for up to 10 minutes', () => {
    const steps = workflow().jobs.deploy.steps;
    const wait = steps[stepIndex(steps, 'wait-revision.sh')];
    expect(wait.env?.STABLE_CHECKS).toBe('12');
    expect(wait.run).toMatch(/wait-revision\.sh "\$\{API_URL\}" "\$\{hash\}" 600$/m);
  });

  it('rolls back on any failure, and prunes without failing the release', () => {
    const steps = workflow().jobs.deploy.steps;
    expect(steps[stepIndex(steps, 'rollback.sh')].if).toBe('failure()');
    const prune = steps[stepIndex(steps, 'prune-config.sh')];
    expect(prune.if).toBeUndefined();
    expect(prune['continue-on-error']).toBe(true);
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

  it('never pushes to git', () => {
    expect(text()).not.toContain('git push');
  });
});

// ── rollback.sh with the GKE stack's workers ─────────────────────────────────

describe('rollback.sh (cashight-gcp workers)', () => {
  let dir: string;
  let calls: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'v2-gke-release-'));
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
    writeFileSync(state, 'deployment=4\ncashight-gcp-parser-worker=1\ncashight-gcp-invoice-parser-worker=1\n');
    const result = spawnSync('bash', [rollback, state], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, PATH: `${path.join(dir, 'bin')}:${process.env.PATH}`, CALLS: calls },
    });
    expect(result.status).toBe(1);
    const log = readFileSync(calls, 'utf8');
    expect(log).toContain('rollout undo deployment/cashight-api -n cashight --to-revision=4');
    expect(log).toContain('update-alias --function-name cashight-gcp-parser-worker --name live --function-version 1');
    expect(log).toContain('update-alias --function-name cashight-gcp-invoice-parser-worker --name live --function-version 1');
  });

  it('also restores the shared auth guard, and no other function', () => {
    const state = path.join(dir, 'state');
    writeFileSync(state, 'deployment=4\ncashight-auth-guard=7\ncashight-statements-api=9\n');
    const result = spawnSync('bash', [rollback, state], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, PATH: `${path.join(dir, 'bin')}:${process.env.PATH}`, CALLS: calls },
    });
    expect(result.status).toBe(1);
    const log = readFileSync(calls, 'utf8');
    expect(log).toContain('update-alias --function-name cashight-auth-guard --name live --function-version 7');
    expect(log).not.toContain('cashight-statements-api');
  });
});
