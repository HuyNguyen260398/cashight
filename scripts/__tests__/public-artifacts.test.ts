import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const directory = join(process.cwd(), '.github/workflows');

/** Each upload-artifact step, up to the next step or job. */
function uploadSteps(source: string): string[] {
  return source.split(/^\s*- (?=name:|uses:)/m).filter((step) => step.includes('actions/upload-artifact@'));
}

// The repository is public, so its artifacts are too. Terraform plans and
// state hold secrets in plain text.
describe('workflow artifacts', () => {
  const workflows = readdirSync(directory).filter((name) => /\.ya?ml$/.test(name));

  it('finds the upload steps', () => {
    const steps = workflows.flatMap((name) => uploadSteps(readFileSync(join(directory, name), 'utf8')));
    expect(steps.length).toBeGreaterThan(0);
  });

  it.each(workflows)('%s never uploads a Terraform plan or state', (name) => {
    for (const step of uploadSteps(readFileSync(join(directory, name), 'utf8'))) {
      expect(step).not.toMatch(/tfplan|tfstate|\.terraform/i);
    }
  });
});
