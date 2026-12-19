import crypto from 'crypto';

import { StatementSchema } from '@cashight/domain/schemas';
import type { Statement } from '@cashight/domain/schemas';

import type { UploadJobClaimResult, UploadJobRecord } from '../../shared/metadata';
import { parsePdfPasswords } from '../../shared/pdf-passwords';
import { statementId, statementObjectKey } from '../../shared/storage';

export interface ProcessJobDependencies {
  getJobRecord: (jobId: string) => Promise<UploadJobRecord | undefined>;
  claimJob: (jobId: string, claimId: string) => Promise<UploadJobClaimResult>;
  transitionToTerminal: (
    jobId: string,
    state: 'SUCCEEDED' | 'CONFLICT' | 'FAILED',
    extra?: {
      errorCode?: string;
      statementId?: string;
      conflict?: { cardLast4: string; year: number; month: number };
    },
  ) => Promise<void>;
  downloadPdf: (key: string) => Promise<Buffer>;
  deletePdf: (key: string) => Promise<void>;
  getSecret: (id: string) => Promise<string>;
  parsePdf: (buffer: Buffer, passwords: string[]) => Promise<Statement>;
  /** The saved statement's upload job, or undefined when nothing is saved. */
  getDestination: (key: string) => Promise<{ jobId?: string } | undefined>;
  writeStatement: (key: string, statement: Statement, jobId: string) => Promise<void>;
  writeMetadata: (params: {
    owner: { workspaceId: 'primary'; subject: string };
    jobId: string;
    statement: Statement;
    objectKey: string;
    sha256: string;
    uploadedAt: string;
  }) => Promise<void>;
  computeSha256: (buffer: Buffer) => Promise<string>;
  now: () => Date;
  enableLegacyWorkspaceFallback?: boolean;
  onLegacyFallback?: () => void;
}

function isPasswordError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return (
    err.name === 'PasswordException' ||
    err.message.toLowerCase().includes('password') ||
    err.message.toLowerCase().includes('encrypted')
  );
}

function isUnsupportedBankError(err: unknown): boolean {
  return err instanceof Error && err.name === 'UnsupportedBankError';
}

function isPdfMagic(buffer: Buffer): boolean {
  return buffer.length >= 4 && buffer.slice(0, 4).toString('ascii') === '%PDF';
}

function parseKeyParts(
  key: string,
  enableLegacyWorkspaceFallback: boolean,
): { workspaceId: 'primary'; legacySubject?: string; jobId: string } {
  const parts = key.split('/');
  if (
    parts.length === 4 &&
    parts[0] === 'uploads' &&
    parts[1] === 'statements' &&
    parts[2] === 'primary' &&
    parts[3].endsWith('.pdf')
  ) {
    return {
      workspaceId: 'primary',
      jobId: parts[3].replace(/\.pdf$/, ''),
    };
  }
  if (
    enableLegacyWorkspaceFallback &&
    parts.length === 3 &&
    parts[0] === 'uploads' &&
    parts[1].length > 0 &&
    parts[2].endsWith('.pdf')
  ) {
    return {
      workspaceId: 'primary',
      legacySubject: parts[1],
      jobId: parts[2].replace(/\.pdf$/, ''),
    };
  }
  throw new Error(`Unexpected S3 key format: ${key}`);
}

export function createProcessJob(deps: ProcessJobDependencies) {
  return async (s3Key: string, claimId: string): Promise<void> => {
    const { workspaceId, legacySubject, jobId } = parseKeyParts(
      s3Key,
      deps.enableLegacyWorkspaceFallback === true,
    );

    const job = await deps.getJobRecord(jobId);
    if (!job) {
      throw new Error(`Upload job not found: ${jobId}`);
    }

    let owner: { workspaceId: 'primary'; subject: string };
    if (legacySubject !== undefined) {
      if (job.owner || job.sub !== legacySubject) {
        throw new Error('Upload job owner mismatch');
      }
      owner = { workspaceId, subject: legacySubject };
      deps.onLegacyFallback?.();
    } else {
      if (!job.owner || job.owner.workspaceId !== workspaceId) {
        throw new Error('Upload job owner mismatch');
      }
      owner = job.owner;
    }

    const now = deps.now();
    const updatedAt = now.toISOString();

    // Check for duplicate delivery — if job is already terminal, skip processing
    const claim = await deps.claimJob(jobId, claimId);
    if (claim === 'already_terminal') {
      // Duplicate delivery of completed job — clean up PDF and exit
      await deps.deletePdf(s3Key);
      return;
    }
    if (claim === 'not_found') {
      throw new Error(`Upload job not found after claim: ${jobId}`);
    }
    // A different message started this job — exit without processing. 'resume'
    // is a retry of the message that started it, so it runs every step again.
    if (claim === 'duplicate') return;

    // Download PDF
    const pdfBuffer = await deps.downloadPdf(s3Key);

    // Validate magic bytes
    if (!isPdfMagic(pdfBuffer)) {
      await deps.transitionToTerminal(jobId, 'FAILED', { errorCode: 'INVALID_PDF' });
      await deps.deletePdf(s3Key);
      return;
    }

    // Verify checksum matches the job record
    const actualSha256 = await deps.computeSha256(pdfBuffer);
    if (actualSha256 !== job.sha256) {
      await deps.transitionToTerminal(jobId, 'FAILED', { errorCode: 'CHECKSUM_MISMATCH' });
      await deps.deletePdf(s3Key);
      return;
    }

    // Parse PDF
    let statement: Statement;
    try {
      const secret = await deps.getSecret(process.env.PDF_PASSWORD_PARAM ?? '');
      const passwords = parsePdfPasswords(secret);
      const rawStatement = await deps.parsePdf(pdfBuffer, passwords);
      // Validate with Zod
      statement = StatementSchema.parse(rawStatement);
    } catch (err) {
      // Checked before the password branch: an unsupported-bank error can carry
      // a message that mentions neither passwords nor encryption.
      if (isUnsupportedBankError(err)) {
        await deps.transitionToTerminal(jobId, 'FAILED', {
          errorCode: 'UNSUPPORTED_BANK',
        });
        await deps.deletePdf(s3Key);
        return;
      }
      if (isPasswordError(err)) {
        await deps.transitionToTerminal(jobId, 'FAILED', { errorCode: 'WRONG_PASSWORD' });
        await deps.deletePdf(s3Key);
        return;
      }
      // Schema or other parse failure
      await deps.transitionToTerminal(jobId, 'FAILED', { errorCode: 'PARSE_ERROR' });
      await deps.deletePdf(s3Key);
      return;
    }

    // Derive destination key
    const [year, month] = statement.statementDate.split('-').map(Number);
    const destKey = statementObjectKey(
      owner.workspaceId,
      statement.cardLast4,
      year,
      month,
    );
    const stmtId = statementId(statement.cardLast4, year, month);

    // Check for conflict
    const existing = await deps.getDestination(destKey);
    // A retry can find the statement its own first attempt saved.
    const savedByThisJob = existing?.jobId === jobId;
    if (existing && !savedByThisJob && !job.force) {
      await deps.transitionToTerminal(jobId, 'CONFLICT', {
        conflict: { cardLast4: statement.cardLast4, year, month },
      });
      await deps.deletePdf(s3Key);
      return;
    }

    // Write statement to S3 — retryable, do NOT delete PDF on failure
    await deps.writeStatement(destKey, statement, jobId);

    // Write metadata to DynamoDB — retryable, do NOT delete PDF on failure
    await deps.writeMetadata({
      owner,
      jobId,
      statement,
      objectKey: destKey,
      sha256: actualSha256,
      uploadedAt: updatedAt,
    });

    // Mark succeeded
    await deps.transitionToTerminal(jobId, 'SUCCEEDED', { statementId: stmtId });
    await deps.deletePdf(s3Key);
  };
}

export function computeSha256(buffer: Buffer): Promise<string> {
  const hash = crypto.createHash('sha256').update(buffer).digest('hex');
  return Promise.resolve(hash);
}
