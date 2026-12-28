import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

// v1 (the AWS serverless app) lives at cashight-old.nghuy.link and
// api.cashight-old.nghuy.link once GKE takes the main names
// (docs/superpowers/specs/2026-12-15-cashight-gke-main-domain-design.md).
// Its build and its smoke check must use the same two names Terraform's
// local.v1_origin and local.v1_api_origin set.
const root = path.resolve(__dirname, '../..');
const converted = spawnSync('yq', ['-o=json', '.', path.join(root, '.github/workflows/application-deploy.yaml')], {
  encoding: 'utf8',
});
if (converted.status !== 0) throw new Error(converted.stderr);
const workflow = JSON.parse(converted.stdout) as {
  jobs: Record<string, { steps: { name?: string; env?: Record<string, string> }[] }>;
};

function step(name: string) {
  for (const job of Object.values(workflow.jobs)) {
    const found = job.steps?.find((s) => s.name === name);
    if (found) return found;
  }
  throw new Error(`step not found: ${name}`);
}

describe('application-deploy.yaml hostnames', () => {
  it('builds the web app for cashight-old.nghuy.link and its API', () => {
    const env = step('Static export (production)').env!;
    expect(env.NEXT_PUBLIC_APP_ORIGIN).toBe('https://cashight-old.nghuy.link');
    expect(env.NEXT_PUBLIC_API_BASE_URL).toBe('https://api.cashight-old.nghuy.link');
  });

  it('smoke-tests the -old names', () => {
    const env = step('Run smoke tests').env!;
    expect(env.APP_URL).toBe('https://cashight-old.nghuy.link');
    expect(env.API_URL).toBe('https://api.cashight-old.nghuy.link');
  });

  it('terraform sets the same two values', () => {
    const main = readFileSync(path.join(root, 'terraform/legacy/main.tf'), 'utf8');
    expect(main).toMatch(/v1_origin\s*=\s*"https:\/\/cashight-old\.nghuy\.link"/);
    expect(main).toMatch(/v1_api_origin\s*=\s*"https:\/\/api\.cashight-old\.nghuy\.link"/);
  });
});
