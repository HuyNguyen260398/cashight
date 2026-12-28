import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
    env: { ...process.env, PATH: `${path.join(dir, 'bin')}:${process.env.PATH}`, CALLS: calls, ...env },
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
});
