import { describe, expect, it, vi } from 'vitest';

import { classify, copyV1Data, type CopyDeps } from '../v2-gke/copy-v1-data';

const statement = (pk: string, key: string) => ({
  PK: pk,
  SK: 'STATEMENT#2026-05#9674',
  objectKey: key,
  cardLast4: '9674',
});
const invoice = {
  PK: 'WORKSPACE#primary',
  SK: 'AWS_INVOICE#2026-07',
  objectKey: 'users/primary/aws-invoices/2026/2026-07.json',
};
const workspaceStatement = statement('WORKSPACE#primary', 'users/primary/statements/9674/2026/2026-05.json');
const legacyStatement = statement('USER#abc-123', 'users/abc-123/statements/9674/2026/2026-05.json');

function fakeDeps(items: Record<string, unknown>[], missing: string[] = []) {
  const calls: string[] = [];
  const deps = {
    scan: vi.fn<CopyDeps['scan']>(async () => items),
    objectExists: vi.fn<CopyDeps['objectExists']>(async (_b, key) => !missing.includes(key)),
    copyObject: vi.fn<CopyDeps['copyObject']>(async (_s, _t, key) => {
      calls.push(`copy ${key}`);
    }),
    put: vi.fn<CopyDeps['put']>(async (_t, item) => {
      calls.push(`put ${String(item.SK)}`);
    }),
  } satisfies CopyDeps;
  return { deps, calls };
}

const options = {
  sourceTable: 'cashight',
  sourceBucket: 'cashight-statements',
  targetTable: 'cashight-gcp',
  targetBucket: 'cashight-gcp-statements-1',
  dryRun: false,
};

describe('classify', () => {
  it('recognises workspace and legacy statements and invoices', () => {
    expect(classify(workspaceStatement)).toBe('statement');
    expect(classify(legacyStatement)).toBe('statement');
    expect(classify(invoice)).toBe('invoice');
  });

  it('rejects everything else', () => {
    expect(classify({ PK: 'AUTHZ#abc', SK: 'PROFILE' })).toBeNull();
    expect(classify({ PK: 'JOB#x', SK: 'METADATA', objectKey: 'uploads/x.pdf' })).toBeNull();
    expect(classify({ PK: 'WORKSPACE#primary', SK: 'AWS_QUERY_CACHE#d#MANIFEST' })).toBeNull();
    expect(classify({ ...workspaceStatement, objectKey: '../etc/passwd' })).toBeNull();
    expect(classify({ ...invoice, PK: 'USER#abc' })).toBeNull();
    expect(classify({ ...invoice, objectKey: workspaceStatement.objectKey })).toBeNull();
  });
});

describe('copyV1Data', () => {
  it('copies each object before writing its record', async () => {
    const { deps, calls } = fakeDeps([workspaceStatement, legacyStatement, invoice, { PK: 'AUTHZ#a', SK: 'PROFILE' }]);

    await expect(copyV1Data(deps, options)).resolves.toEqual({
      statements: 2,
      invoices: 1,
      missingObjects: 0,
      skipped: 1,
    });
    expect(deps.scan).toHaveBeenCalledWith('cashight');
    expect(calls).toEqual([
      `copy ${workspaceStatement.objectKey}`,
      `put ${workspaceStatement.SK}`,
      `copy ${legacyStatement.objectKey}`,
      `put ${legacyStatement.SK}`,
      `copy ${invoice.objectKey}`,
      `put ${invoice.SK}`,
    ]);
    expect(deps.copyObject).toHaveBeenCalledWith('cashight-statements', 'cashight-gcp-statements-1', invoice.objectKey);
    expect(deps.put).toHaveBeenCalledWith('cashight-gcp', invoice);
  });

  it('skips a record whose object is missing, writing nothing for it', async () => {
    const { deps } = fakeDeps([workspaceStatement, invoice], [invoice.objectKey]);

    await expect(copyV1Data(deps, options)).resolves.toMatchObject({ statements: 1, invoices: 0, missingObjects: 1 });
    expect(deps.put).toHaveBeenCalledTimes(1);
  });

  it('writes nothing on a dry run', async () => {
    const { deps } = fakeDeps([workspaceStatement, invoice]);

    await expect(copyV1Data(deps, { ...options, dryRun: true })).resolves.toMatchObject({ statements: 1, invoices: 1 });
    expect(deps.copyObject).not.toHaveBeenCalled();
    expect(deps.put).not.toHaveBeenCalled();
  });

  it('refuses a v1 target or a source equal to the target', async () => {
    const { deps } = fakeDeps([workspaceStatement]);

    await expect(copyV1Data(deps, { ...options, targetTable: 'cashight' })).rejects.toThrow(/v1/);
    await expect(copyV1Data(deps, { ...options, targetBucket: 'cashight-statements' })).rejects.toThrow(/v1/);
    await expect(
      copyV1Data(deps, { ...options, sourceBucket: 'x', targetBucket: 'x' }),
    ).rejects.toThrow(/same/);
    expect(deps.scan).not.toHaveBeenCalled();
  });
});
