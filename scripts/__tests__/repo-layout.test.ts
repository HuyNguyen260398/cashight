import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// Pins the repository layout: one production stack (GKE), with nothing it runs
// borrowed from a retired one
// (docs/superpowers/specs/2026-12-27-gke-only-layout-design.md).
const root = path.resolve(__dirname, '../..');
const read = (file: string) => readFileSync(path.join(root, file), 'utf8');

// yq is already a release-script dependency; no YAML package in the repo.
function yaml(file: string) {
  const out = spawnSync('yq', ['-o=json', '.', path.join(root, file)], { encoding: 'utf8' });
  if (out.status !== 0) throw new Error(out.stderr);
  return JSON.parse(out.stdout);
}

describe('the release workflow', () => {
  const file = '.github/workflows/gke-release.yaml';
  const paths: string[] = yaml(file).on.push.paths;
  const called = [...new Set(read(file).match(/(?<=(?:bash|node) )scripts\/[\w./-]+/g))];

  it('calls scripts', () => {
    expect(called.length).toBeGreaterThan(8);
  });

  it('runs no script from a retired stack', () => {
    expect(called.filter((s) => /^scripts\/(platform|v2|v2-minimal)\//.test(s))).toEqual([]);
  });

  it.each(called)('%s exists and triggers a release when it changes', (script) => {
    expect(existsSync(path.join(root, script))).toBe(true);
    const covered = paths.some((p) => (p.endsWith('/**') ? script.startsWith(p.slice(0, -2)) : p === script));
    expect(covered).toBe(true);
  });
});

function tracked(...pathspecs: string[]): string[] {
  const out = spawnSync('git', ['ls-files', '--', ...pathspecs], { cwd: root, encoding: 'utf8' });
  if (out.status !== 0) throw new Error(out.stderr);
  return out.stdout.split('\n').filter(Boolean);
}

describe('v1 (terraform/legacy)', () => {
  it('leaves no Terraform code directly in terraform/', () => {
    expect(tracked('terraform').filter((f) => /^terraform\/[^/]+$/.test(f))).toEqual(['terraform/.gitignore']);
    expect(tracked('terraform/tests')).toEqual([]);
  });

  it('keeps its state key, so it can be brought back', () => {
    expect(read('terraform/legacy/backend.tf')).toMatch(/^\s*key\s*=\s*"cashight\/terraform\.tfstate"$/m);
  });

  // An apply there recreates v1; only its own guide may lead to one.
  it('is entered by no guide except the one that brings it back', () => {
    const guides = tracked('docs/*.md').filter((f) => !/^docs\/(superpowers|plans)\/|^docs\/v1-bring-back\.md$/.test(f));
    expect(guides.length).toBeGreaterThan(10);
    expect(guides.filter((f) => /cd terraform\/legacy|-chdir=terraform\/legacy/.test(read(f)))).toEqual([]);
  });

  // v1 is retired: a run started with the defaults must not recreate it.
  it('is never the default of Infrastructure Deploy', () => {
    const { root: input } = yaml('.github/workflows/infrastructure-deploy.yaml').on.workflow_dispatch.inputs;
    expect(input.options).toEqual(['terraform/shared', 'terraform/legacy']);
    expect(input.default).toBe('terraform/shared');
  });
});

// Git keeps the EKS stacks: tag archive/eks.
const RETIRED = [
  'terraform/v2',
  'terraform/v2-minimal',
  'terraform/platform',
  'terraform/platform-base',
  'terraform/grafana',
  'deploy/platform',
  'deploy/workloads',
  'deploy/cashight/base',
  'deploy/cashight/overlays/v2',
  'deploy/cashight/overlays/v2-minimal',
  'scripts/platform',
  'scripts/v2',
  'scripts/v2-minimal',
  'scripts/local/telemetry-drill.ts',
  'scripts/local/telemetry-audit.ts',
  'docs/platform.md',
  'docs/v2-minimal.md',
  'docs/v2-resources.md',
  'docs/observability.md',
];

describe('the retired EKS stacks', () => {
  it.each(RETIRED)('%s is deleted', (target) => {
    expect(tracked(target)).toEqual([]);
  });

  it('leave one shared Terraform module', () => {
    const modules = new Set(tracked('terraform/modules').map((f) => f.split('/')[2]));
    expect([...modules]).toEqual(['cashight_api_access']);
  });

  it('are not named by any path in the code or CI', () => {
    const names = RETIRED.map((t) => t.replaceAll('.', '\\.')).join('|');
    const pattern = new RegExp(`(?<![\\w-])(?:${names}|terraform/modules/platform_\\w+)(?![\\w-])`, 'g');
    const found = tracked('.github', 'scripts', 'deploy', 'backend', 'terraform')
      .filter((f) => f !== 'scripts/__tests__/repo-layout.test.ts')
      .flatMap((f) => (read(f).match(pattern) ?? []).map((match) => `${f}: ${match}`));
    expect(found).toEqual([]);
  });
});

describe('Markdown links', () => {
  const docs = tracked('CLAUDE.md', 'README.md', 'AGENTS.md', 'docs').filter((f) =>
    /^(CLAUDE|README|AGENTS)\.md$|^docs\/((runbooks|codebase)\/)?[^/]+\.md$/.test(f),
  );

  it.each(docs)('%s links only to files that exist', (doc) => {
    const text = read(doc).replace(/```[\s\S]*?```/g, '');
    const broken = [...text.matchAll(/\]\(<?([^)\s>]+)>?(?:\s+"[^"]*")?\)/g)]
      .map((m) => m[1].split('#')[0])
      .filter((target) => target && !/^[a-z]+:/i.test(target))
      .filter((target) => !existsSync(path.resolve(root, path.dirname(doc), decodeURI(target))));
    expect(broken).toEqual([]);
  });
});

describe('the Terraform roots', () => {
  it('are one plainly named folder per stack', () => {
    const folders = new Set(tracked('terraform').filter((f) => f.split('/').length > 2).map((f) => f.split('/')[1]));
    expect([...folders].sort()).toEqual(['cluster', 'data', 'gke', 'legacy', 'modules', 'monitoring', 'shared', 'workers']);
  });

  // A key without its state would plan to create production a second time.
  it.each(['data', 'gke', 'monitoring', 'shared', 'workers'])('%s keeps its state under its own name', (folder) => {
    const [, key] = read(`terraform/${folder}/backend.tf`).match(/^\s*key\s*=\s*"([^"]+)"$/m) ?? [];
    expect(key).toBe(`cashight/${folder}/terraform.tfstate`);
  });

  // Each cluster has its own state; scripts/gke/apply-cluster.sh passes the key.
  it('cluster names no state of its own', () => {
    expect(read('terraform/cluster/backend.tf')).not.toMatch(/^\s*key\s*=/m);
  });

  it('read each other only through keys a root owns', () => {
    const owned = ['data', 'gke', 'monitoring', 'shared', 'workers'].map((f) => `cashight/${f}/terraform.tfstate`);
    const used = tracked('terraform/*.tf').flatMap((f) => read(f).match(/cashight\/[\w-]+\/terraform\.tfstate/g) ?? []);
    expect(used.filter((key) => !owned.includes(key))).toEqual([]);
  });
});

// Names of things that exist in Google Cloud or AWS. The next project replaces
// the cluster and drops them.
const LIVE = ['cashight-v2-gke', 'cashight-v2-gke-api', 'cashight-v2-gke-api-main', 'cashight-v2-gke-ci'];
const LIVE_LABELS = ['v2-gke', 'v2-gke-data', 'v2-workers'];

describe('the name v2', () => {
  it('is left only in live resource names, labels and tags', () => {
    const found = tracked('terraform', 'scripts', 'deploy', '.github')
      .filter((f) => !f.startsWith('terraform/legacy/') && f !== 'scripts/__tests__/repo-layout.test.ts')
      .flatMap((f) => {
        const text = read(f)
          .replace(/docs\/superpowers\/[\w./-]+/g, '')
          .replace(new RegExp(`nvironment\\s*=\\s*"(?:${LIVE_LABELS.join('|')})"`, 'g'), '');
        return (text.match(/[\w-]*\bv2[-_][\w-]*/gi) ?? []).filter((name) => !LIVE.includes(name)).map((name) => `${f}: ${name}`);
      });
    expect([...new Set(found)]).toEqual([]);
  });

  it('is in no Terraform reference to the deleted EKS stack', () => {
    const files = tracked('terraform/*.tf').filter((f) => !f.startsWith('terraform/legacy/'));
    expect(files.filter((f) => /cashight-v2(?!-gke)|cashight\/v2/i.test(read(f)))).toEqual([]);
  });
});
