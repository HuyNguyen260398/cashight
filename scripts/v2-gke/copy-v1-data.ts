/**
 * Copy v1's bank statements and AWS invoices into the GKE data plane, so the
 * GKE app shows the same data as v1.
 *
 * For every STATEMENT# and AWS_INVOICE# record in the v1 table, it copies the
 * JSON object the record points at (same key) into the GKE statements bucket,
 * then writes the record to the GKE table. Object first, so a record never
 * points at a missing object. Keys are deterministic, so a re-run overwrites
 * the same items and refreshes the GKE copy from v1.
 *
 * Reads v1 only; refuses a v1 table or bucket as the target. Skips everything
 * else (authorization profiles, upload jobs, query caches): the authorization
 * seed is scripts/v2/seed-authz.ts. Prints counts, never record contents.
 *
 * Usage:
 *   pnpm tsx scripts/v2-gke/copy-v1-data.ts \
 *     --source-table cashight --source-bucket cashight-statements \
 *     --target-table cashight-gcp --target-bucket <statements_bucket_name> [--dry-run]
 * See docs/v2-gke.md.
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { CopyObjectCommand, HeadObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { DynamoDBDocumentClient, PutCommand, ScanCommand } from '@aws-sdk/lib-dynamodb';

/** v1's data stores. The copy never writes into them. */
const V1_TABLE = 'cashight';
const V1_BUCKET = 'cashight-statements';

const PARTITION = /^(?:WORKSPACE#primary|USER#[A-Za-z0-9][A-Za-z0-9._:-]*)$/;
const STATEMENT_SK = /^STATEMENT#\d{4}-\d{2}#\d{4}$/;
const INVOICE_SK = /^AWS_INVOICE#\d{4}-(0[1-9]|1[0-2])$/;
const OBJECT_KEY = /^users\/[A-Za-z0-9][A-Za-z0-9._:-]*\/(?:statements|aws-invoices)\/[0-9/-]+\.json$/;

export type CopyKind = 'statement' | 'invoice';

export interface CopyDeps {
  /** Every item in the table. */
  scan(table: string): Promise<Record<string, unknown>[]>;
  objectExists(bucket: string, key: string): Promise<boolean>;
  /** Server-side copy, same key in both buckets. */
  copyObject(sourceBucket: string, targetBucket: string, key: string): Promise<void>;
  /** Unconditional overwrite. */
  put(table: string, item: Record<string, unknown>): Promise<void>;
}

export interface CopyOptions {
  sourceTable: string;
  sourceBucket: string;
  targetTable: string;
  targetBucket: string;
  dryRun: boolean;
}

export interface CopyReport {
  statements: number;
  invoices: number;
  /** Records whose object is missing from the source bucket: not copied. */
  missingObjects: number;
  /** Items that are not statement or invoice records. */
  skipped: number;
}

export function classify(item: Record<string, unknown>): CopyKind | null {
  const { PK, SK, objectKey } = item;
  if (typeof PK !== 'string' || typeof SK !== 'string' || typeof objectKey !== 'string') return null;
  if (!PARTITION.test(PK) || !OBJECT_KEY.test(objectKey)) return null;
  if (STATEMENT_SK.test(SK) && objectKey.includes('/statements/')) return 'statement';
  if (PK === 'WORKSPACE#primary' && INVOICE_SK.test(SK) && objectKey.includes('/aws-invoices/')) {
    return 'invoice';
  }
  return null;
}

export async function copyV1Data(deps: CopyDeps, options: CopyOptions): Promise<CopyReport> {
  if (options.targetTable === V1_TABLE || options.targetBucket === V1_BUCKET) {
    throw new Error('Refusing: the target is a v1 table or bucket');
  }
  if (options.sourceTable === options.targetTable || options.sourceBucket === options.targetBucket) {
    throw new Error('Refusing: source and target are the same');
  }

  const report: CopyReport = { statements: 0, invoices: 0, missingObjects: 0, skipped: 0 };
  for (const item of await deps.scan(options.sourceTable)) {
    const kind = classify(item);
    if (!kind) {
      report.skipped += 1;
      continue;
    }
    const key = item.objectKey as string;
    if (!(await deps.objectExists(options.sourceBucket, key))) {
      report.missingObjects += 1;
      continue;
    }
    if (!options.dryRun) {
      await deps.copyObject(options.sourceBucket, options.targetBucket, key);
      await deps.put(options.targetTable, item);
    }
    if (kind === 'statement') report.statements += 1;
    else report.invoices += 1;
  }
  return report;
}

function readOption(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function awsDeps(db: DynamoDBDocumentClient, s3: S3Client): CopyDeps {
  return {
    async scan(table) {
      const items: Record<string, unknown>[] = [];
      let startKey: Record<string, unknown> | undefined;
      do {
        const page = await db.send(new ScanCommand({ TableName: table, ExclusiveStartKey: startKey }));
        items.push(...(page.Items ?? []));
        startKey = page.LastEvaluatedKey;
      } while (startKey);
      return items;
    },
    async objectExists(bucket, key) {
      try {
        await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
        return true;
      } catch (error) {
        if ((error as { name?: string }).name === 'NotFound') return false;
        throw error;
      }
    },
    async copyObject(sourceBucket, targetBucket, key) {
      await s3.send(
        new CopyObjectCommand({
          Bucket: targetBucket,
          Key: key,
          CopySource: `${sourceBucket}/${encodeURIComponent(key).replace(/%2F/g, '/')}`,
        }),
      );
    },
    async put(table, item) {
      await db.send(new PutCommand({ TableName: table, Item: item }));
    },
  };
}

async function main(): Promise<void> {
  const options = {
    sourceTable: readOption('--source-table'),
    sourceBucket: readOption('--source-bucket'),
    targetTable: readOption('--target-table'),
    targetBucket: readOption('--target-bucket'),
  };
  if (Object.values(options).some((value) => !value)) {
    throw new Error(
      'Usage: pnpm tsx scripts/v2-gke/copy-v1-data.ts --source-table <t> --source-bucket <b> --target-table <t> --target-bucket <b> [--dry-run]',
    );
  }
  const dryRun = process.argv.includes('--dry-run');
  const region = process.env.AWS_REGION ?? 'ap-southeast-1';
  const db = DynamoDBDocumentClient.from(new DynamoDBClient({ region }));
  const s3 = new S3Client({ region });

  const report = await copyV1Data(awsDeps(db, s3), { ...(options as Omit<CopyOptions, 'dryRun'>), dryRun });
  console.log(
    `${dryRun ? 'dry-run ' : ''}statements=${report.statements} invoices=${report.invoices} ` +
      `missingObjects=${report.missingObjects} skipped=${report.skipped}`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
