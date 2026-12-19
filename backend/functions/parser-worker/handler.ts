import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3ServiceException,
  type S3Client,
} from '@aws-sdk/client-s3';
import { parseStatementPdf } from '@cashight/domain/parsers';

import { dynamoDocumentClient, s3Client } from '../../shared/clients';
import { requiredEnvironmentValue } from '../../shared/config';
import {
  claimUploadJob,
  getUploadJobRecord,
  transitionJobState,
  putStatementMetadata,
} from '../../shared/metadata';
import { getSecretString } from '../../shared/secrets';
import { parseS3Notification } from '../../shared/s3-notification';
import { statementId } from '../../shared/storage';
import { MetricUnit, metrics } from '../../shared/observability';
import { createProcessJob, computeSha256 } from './process-job';

interface SQSRecord {
  messageId: string;
  body: string;
}

interface SQSEvent {
  Records: SQSRecord[];
}

interface SQSBatchResponse {
  batchItemFailures: Array<{ itemIdentifier: string }>;
}

/** S3 metadata key naming the upload job that saved a statement. */
const UPLOAD_JOB_ID = 'upload-job-id';

export async function getStatementDestination(
  client: S3Client,
  bucket: string,
  key: string,
): Promise<{ jobId?: string } | undefined> {
  try {
    const head = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
    return { jobId: head.Metadata?.[UPLOAD_JOB_ID] };
  } catch (err) {
    // The worker role may not list the bucket, so S3 answers 403, not 404, for
    // a missing object. Anything else is retried: treating an outage as
    // "missing" would replace a saved statement without asking.
    const status = err instanceof S3ServiceException ? err.$metadata.httpStatusCode : undefined;
    if (status === 404 || status === 403) return undefined;
    throw err;
  }
}

function createProductionProcessJob(tableName: string, uploadBucket: string, statementBucket: string) {
  return createProcessJob({
    getJobRecord: (jobId) => getUploadJobRecord(dynamoDocumentClient, tableName, jobId),

    claimJob: (jobId, claimId) =>
      claimUploadJob(
        dynamoDocumentClient,
        tableName,
        jobId,
        claimId,
        new Date().toISOString(),
      ),

    transitionToTerminal: (jobId, state, extra = {}) =>
      transitionJobState(
        dynamoDocumentClient,
        tableName,
        jobId,
        'PROCESSING',
        state,
        new Date().toISOString(),
        extra,
      ).then(() => undefined),

    downloadPdf: async (key) => {
      const res = await s3Client.send(
        new GetObjectCommand({ Bucket: uploadBucket, Key: key }),
      );
      const chunks: Uint8Array[] = [];
      for await (const chunk of res.Body as AsyncIterable<Uint8Array>) {
        chunks.push(chunk);
      }
      return Buffer.concat(chunks);
    },

    deletePdf: (key) =>
      s3Client.send(new DeleteObjectCommand({ Bucket: uploadBucket, Key: key })).then(() => undefined),

    getSecret: (secretId) => getSecretString(secretId),

    parsePdf: (buffer, passwords) => parseStatementPdf(buffer, passwords),

    getDestination: (key) => getStatementDestination(s3Client, statementBucket, key),

    writeStatement: async (key, statement, jobId) => {
      await s3Client.send(
        new PutObjectCommand({
          Bucket: statementBucket,
          Key: key,
          Body: JSON.stringify(statement),
          ContentType: 'application/json',
          Metadata: { [UPLOAD_JOB_ID]: jobId },
        }),
      );
    },

    writeMetadata: async ({ owner, statement, objectKey, sha256, uploadedAt }) => {
      const [year, month] = statement.statementDate.split('-').map(Number);
      const mm = String(month).padStart(2, '0');
      await putStatementMetadata(dynamoDocumentClient, tableName, {
        PK: `WORKSPACE#${owner.workspaceId}`,
        SK: `STATEMENT#${year}-${mm}#${statement.cardLast4}`,
        statementId: statementId(statement.cardLast4, year, month),
        objectKey,
        cardLast4: statement.cardLast4,
        bank: statement.bank,
        statementDate: statement.statementDate,
        totalSpend: statement.totals.totalSpend,
        transactionCount: statement.transactions.length,
        sha256,
        uploadedAt,
      });
    },

    computeSha256,
    now: () => new Date(),
    enableLegacyWorkspaceFallback:
      process.env.ENABLE_LEGACY_WORKSPACE_FALLBACK === 'true',
    onLegacyFallback: () => {
      metrics.addMetric('LegacyWorkspaceFallback', MetricUnit.Count, 1);
    },
  });
}

export async function handler(event: SQSEvent): Promise<SQSBatchResponse> {
  const tableName = requiredEnvironmentValue('TABLE_NAME');
  const uploadBucket = requiredEnvironmentValue('UPLOAD_BUCKET');
  const statementBucket = requiredEnvironmentValue('STATEMENTS_BUCKET');

  return createParserWorkerHandler(createProductionProcessJob(tableName, uploadBucket, statementBucket))(event);
}

export function createParserWorkerHandler(
  processJob: (s3Key: string, claimId: string) => Promise<void>,
) {
  return async (event: SQSEvent): Promise<SQSBatchResponse> => {
    const batchItemFailures: Array<{ itemIdentifier: string }> = [];

    for (const record of event.Records) {
      try {
        const message = parseS3Notification(record.body);
        if (message.kind === 'test') {
          console.info({ messageId: record.messageId, skipped: 's3:TestEvent' });
          continue;
        }
        await processJob(message.key, record.messageId);
      } catch (err) {
        console.error({ messageId: record.messageId, err: (err as Error).message });
        batchItemFailures.push({ itemIdentifier: record.messageId });
      }
    }

    return { batchItemFailures };
  };
}
