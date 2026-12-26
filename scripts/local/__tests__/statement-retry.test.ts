import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { HeadObjectCommand, S3ServiceException, type S3Client } from '@aws-sdk/client-s3';
import type { Statement } from '@cashight/domain/schemas';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createParserWorkerHandler,
  getStatementDestination,
} from '../../../backend/functions/parser-worker/handler';
import {
  computeSha256,
  createProcessJob,
  type ProcessJobDependencies,
} from '../../../backend/functions/parser-worker/process-job';
import {
  claimUploadJob,
  getUploadJobRecord,
  putUploadJobRecord,
  transitionJobState,
} from '../../../backend/shared/metadata';
import { createLocalDynamoClient } from '../dynamo';

// SQS redelivers a failed message with the same messageId. These tests run the
// real job-state code against the local DynamoDB emulator, fail the first
// delivery at one step, and check that the second one finishes the job.
const TABLE = 'test';
const JOB_ID = '8193504f-8e42-43a4-b780-061601a02572';
const KEY = `uploads/statements/primary/${JOB_ID}.pdf`;
const DEST = 'users/primary/statements/5678/2026/2026-11.json';
const PDF = Buffer.from('%PDF-1.4 test');
const AT = '2026-12-19T03:39:49.000Z';

const statement: Statement = {
  bank: 'TPBank',
  cardLast4: '5678',
  statementDate: '2026-11-01',
  paymentDueDate: '2026-11-25',
  creditLimit: 50000000,
  totals: {
    previousBalance: 0,
    statementBalance: 150000,
    minimumPayment: 7500,
    totalSpend: 150000,
    totalInstallments: 0,
    totalCashback: 0,
    totalFeesAndInterest: 0,
  },
  transactions: [],
};

let dataDir: string;
const dynamo = createLocalDynamoClient();
const previousDataDir = process.env.LOCAL_DATA_DIR;

beforeAll(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cashight-retry-'));
  process.env.LOCAL_DATA_DIR = dataDir;
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterAll(async () => {
  if (previousDataDir === undefined) delete process.env.LOCAL_DATA_DIR;
  else process.env.LOCAL_DATA_DIR = previousDataDir;
  await fs.rm(dataDir, { recursive: true, force: true });
  vi.restoreAllMocks();
});
beforeEach(async () => {
  await fs.rm(path.join(dataDir, 'table.json'), { force: true });
  await putUploadJobRecord(dynamo, TABLE, {
    PK: `JOB#${JOB_ID}`,
    SK: 'METADATA',
    owner: { workspaceId: 'primary', subject: 'user-123' },
    state: 'PENDING_UPLOAD',
    sha256: await computeSha256(PDF),
    force: false,
    createdAt: AT,
    updatedAt: AT,
    expiresAtEpoch: 1900000000,
  });
});

function setup() {
  const pdfs = new Map([[KEY, PDF]]);
  const saved = new Map<string, { statement: Statement; jobId?: string }>();
  const deps: ProcessJobDependencies = {
    getJobRecord: (jobId) => getUploadJobRecord(dynamo, TABLE, jobId),
    claimJob: (jobId, claimId) => claimUploadJob(dynamo, TABLE, jobId, claimId, AT),
    transitionToTerminal: (jobId, state, extra = {}) =>
      transitionJobState(dynamo, TABLE, jobId, 'PROCESSING', state, AT, extra).then(
        () => undefined,
      ),
    downloadPdf: vi.fn(async (key: string) => {
      const pdf = pdfs.get(key);
      if (!pdf) throw new Error('missing pdf');
      return pdf;
    }),
    deletePdf: vi.fn(async (key: string) => void pdfs.delete(key)),
    getSecret: async () => '',
    parsePdf: async () => statement,
    getDestination: vi.fn(async (key: string) => {
      const found = saved.get(key);
      return found && { jobId: found.jobId };
    }),
    writeStatement: vi.fn(async (key: string, value: Statement, jobId: string) => {
      saved.set(key, { statement: value, jobId });
    }),
    writeMetadata: vi.fn(async () => undefined),
    computeSha256,
    now: () => new Date(AT),
  };
  const deliver = (messageId: string) =>
    createParserWorkerHandler(createProcessJob(deps))({
      Records: [
        {
          messageId,
          body: JSON.stringify({
            Records: [{ s3: { bucket: { name: 'uploads' }, object: { key: KEY } } }],
          }),
        },
      ],
    });
  return { deps, pdfs, saved, deliver };
}

const RETRY = { batchItemFailures: [{ itemIdentifier: 'm-1' }] };
const DONE = { batchItemFailures: [] };
const job = () => getUploadJobRecord(dynamo, TABLE, JOB_ID);

describe('statement upload retries', () => {
  it.each(['downloadPdf', 'getDestination', 'writeStatement', 'writeMetadata', 'deletePdf'] as const)(
    'finishes the job when the first delivery fails at %s',
    async (step) => {
      const { deps, pdfs, saved, deliver } = setup();
      vi.mocked(deps[step]).mockRejectedValueOnce(new Error('temporary'));

      await expect(deliver('m-1')).resolves.toEqual(RETRY);
      await expect(deliver('m-1')).resolves.toEqual(DONE);

      expect(await job()).toMatchObject({ state: 'SUCCEEDED', statementId: '2026-11-5678' });
      expect(saved.get(DEST)).toEqual({ statement, jobId: JOB_ID });
      expect(deps.writeMetadata).toHaveBeenCalled();
      expect(pdfs.size).toBe(0);
    },
  );

  it('still reports a conflict when another upload saved that month', async () => {
    const { deps, saved, deliver } = setup();
    saved.set(DEST, { statement, jobId: 'another-job' });
    vi.mocked(deps.downloadPdf).mockRejectedValueOnce(new Error('temporary'));

    await deliver('m-1');
    await expect(deliver('m-1')).resolves.toEqual(DONE);

    expect(await job()).toMatchObject({
      state: 'CONFLICT',
      conflict: { cardLast4: '5678', year: 2026, month: 11 },
    });
    expect(deps.writeStatement).not.toHaveBeenCalled();
  });

  it('reports a conflict with a statement saved before job IDs were recorded', async () => {
    const { saved, deliver } = setup();
    saved.set(DEST, { statement });
    await deliver('m-1');
    expect(await job()).toMatchObject({ state: 'CONFLICT' });
  });

  it('leaves a job alone when a different message started it', async () => {
    const { deps, deliver } = setup();
    vi.mocked(deps.downloadPdf).mockRejectedValueOnce(new Error('temporary'));
    await deliver('m-1');

    await expect(deliver('m-2')).resolves.toEqual(DONE);

    expect(deps.downloadPdf).toHaveBeenCalledOnce();
    expect(deps.deletePdf).not.toHaveBeenCalled();
    expect(await job()).toMatchObject({ state: 'PROCESSING' });
  });
});

describe('claimUploadJob', () => {
  const claim = (claimId: string, jobId = JOB_ID) =>
    claimUploadJob(dynamo, TABLE, jobId, claimId, AT);

  it('claims once, resumes for the same message and refuses another', async () => {
    await expect(claim('m-1')).resolves.toBe('claimed');
    await expect(claim('m-1')).resolves.toBe('resume');
    await expect(claim('m-2')).resolves.toBe('duplicate');
  });

  it('reports finished and missing jobs', async () => {
    await claim('m-1');
    await transitionJobState(dynamo, TABLE, JOB_ID, 'PROCESSING', 'SUCCEEDED', AT);
    await expect(claim('m-1')).resolves.toBe('already_terminal');
    await expect(claim('m-1', 'missing')).resolves.toBe('not_found');
  });
});

describe('getStatementDestination', () => {
  const s3Error = (status: number) =>
    new S3ServiceException({
      name: 'Error',
      $fault: status < 500 ? 'client' : 'server',
      $metadata: { httpStatusCode: status },
    });
  const lookup = (send: ReturnType<typeof vi.fn>) =>
    getStatementDestination({ send } as unknown as S3Client, 'statements', DEST);

  it('returns the upload job that saved the statement', async () => {
    const send = vi.fn().mockResolvedValue({ Metadata: { 'upload-job-id': JOB_ID } });
    await expect(lookup(send)).resolves.toEqual({ jobId: JOB_ID });
    expect(send.mock.calls[0][0]).toBeInstanceOf(HeadObjectCommand);
    await expect(lookup(vi.fn().mockResolvedValue({}))).resolves.toEqual({ jobId: undefined });
  });

  it.each([404, 403])('treats %i as no statement', async (status) => {
    await expect(lookup(vi.fn().mockRejectedValue(s3Error(status)))).resolves.toBeUndefined();
  });

  it('does not mistake an S3 outage for a missing statement', async () => {
    await expect(lookup(vi.fn().mockRejectedValue(s3Error(503)))).rejects.toThrow();
  });
});
