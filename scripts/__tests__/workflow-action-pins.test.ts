import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const directory = join(process.cwd(), '.github/workflows');
const workflows = readdirSync(directory).filter((name) => /\.ya?ml$/.test(name));

// A tag can be moved to other code after we review it; a commit SHA cannot.
// The version comment is what Dependabot reads and updates with the SHA.
describe('workflow actions', () => {
  it.each(workflows)('%s pins every action to a commit SHA with its version', (name) => {
    const uses = readFileSync(join(directory, name), 'utf8')
      .split('\n')
      .filter((line) => /^\s*(- )?uses:/.test(line))
      .map((line) => line.replace(/^\s*(- )?uses:\s*/, '').trim());
    expect(uses.length).toBeGreaterThan(0);
    for (const use of uses) {
      expect(use).toMatch(/^[\w.-]+\/[\w./-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/);
    }
  });
});
