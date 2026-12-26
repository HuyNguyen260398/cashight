import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { expectations } from '../../scripts/private-fixtures';

// This repository is public. The real values are known only to the gitignored
// test-pdfs/expected.json, so this check runs locally and skips itself in CI.
describe.skipIf(!expectations)('private statement values', () => {
  it('appear in no tracked file', () => {
    const { tpbank, vib, neverPublish } = expectations!;
    const amounts = [tpbank, vib]
      .flatMap((s) => [s.creditLimit, ...Object.values(s.totals)])
      .filter((n) => n >= 100_000)
      .map((n) => n.toLocaleString('en-US').replaceAll(',', '[.,_]?'));
    const pattern = `(^|[^0-9A-Za-z])(${[...amounts, ...neverPublish].join('|')})([^0-9A-Za-z]|$)`;
    let files = '';
    try {
      files = execFileSync(
        'git',
        ['grep', '-lIE', pattern, '--', ':!*.lock.hcl', ':!pnpm-lock.yaml', ':!*.svg'],
        { cwd: path.resolve(__dirname, '../..'), encoding: 'utf8' },
      );
    } catch (error) {
      // git grep exits 1 when nothing matches, which is the passing case.
      if ((error as { status?: number }).status !== 1) throw error;
    }
    // File names only: printing the match would repeat the private value.
    expect(files.trim().split('\n').filter(Boolean)).toEqual([]);
  });
});
