import { GetObjectCommand, PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { WorkspaceIdSchema, type WorkspaceId } from '@cashight/domain/workspace';
import { z } from 'zod';

export interface CsvCostResult {
  currencyOrUnit: string;
  periods: { start: string; end: string }[];
  breakdown: { groupValues: string[]; total: string; values: string[] }[];
}

const EXPORT_EXPIRY_SECONDS = 5 * 60;
const DigestSchema = z.string().regex(/^[a-f0-9]{64}$/);
const UuidSchema = z.string().uuid();
const DecimalSchema = z.string().regex(/^-?\d+(?:\.\d+)?$/);
const IsoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

interface S3Sender {
  send(command: never): Promise<unknown>;
}

export interface CostCsvExporterDependencies {
  s3: S3Sender;
  bucket: string;
  now?: () => Date;
  randomUUID?: () => string;
  presignGet?: (input: {
    bucket: string;
    key: string;
    expiresIn: number;
  }) => Promise<string>;
}

export interface CostCsvExportResponse {
  downloadUrl: string;
  expiresAt: string;
  fileName: string;
}

function csvCell(value: string): string {
  const formulaSafe = /^[=+\-@]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(formulaSafe)
    ? `"${formulaSafe.replace(/"/g, '""')}"`
    : formulaSafe;
}

function validateCsvResult(
  result: CsvCostResult,
  groupCount: number,
): void {
  if (!result.currencyOrUnit || result.periods.length === 0) {
    throw new Error('Cost CSV result is incomplete.');
  }
  for (const period of result.periods) {
    IsoDateSchema.parse(period.start);
    IsoDateSchema.parse(period.end);
  }
  for (const row of result.breakdown) {
    if (
      row.groupValues.length > groupCount ||
      row.values.length !== result.periods.length
    ) {
      throw new Error('Cost CSV row does not match the active report.');
    }
    DecimalSchema.parse(row.total);
    for (const value of row.values) DecimalSchema.parse(value);
  }
}

export function createCostCsvBytes(
  result: CsvCostResult,
  { groupCount, plainNumbers }: { groupCount: number; plainNumbers: boolean },
): Uint8Array {
  validateCsvResult(result, groupCount);
  const header = [
    ...Array.from({ length: groupCount }, (_, index) => `Group ${index + 1}`),
    'Currency/Unit',
    'Total',
    ...result.periods.map((period) => period.start),
  ];
  const rows = result.breakdown.map((row) => [
    ...Array.from({ length: groupCount }, (_, index) => row.groupValues[index] ?? ''),
    result.currencyOrUnit,
    row.total,
    ...row.values,
  ]);
  const csv = [header, ...rows]
    .map((row, rowIndex) => row.map((value, column) => {
      // Only validated decimal cells may bypass formula escaping.
      if (plainNumbers && rowIndex > 0 && column > groupCount) return value;
      return csvCell(value);
    }).join(','))
    .join('\r\n');
  return new TextEncoder().encode(`\uFEFF${csv}\r\n`);
}

function sendS3<T>(client: S3Sender, command: object): Promise<T> {
  return client.send(command as never) as Promise<T>;
}

export function createCostCsvStore(
  dependencies: CostCsvExporterDependencies,
) {
  const now = dependencies.now ?? (() => new Date());
  const randomUUID = dependencies.randomUUID ?? (() => crypto.randomUUID());
  const presignGet =
    dependencies.presignGet ??
    (async ({ bucket, key, expiresIn }) =>
      getSignedUrl(
        dependencies.s3 as unknown as S3Client,
        new GetObjectCommand({ Bucket: bucket, Key: key }),
        { expiresIn },
      ));

  async function store({ workspaceId, digest, body, filePrefix }: {
    workspaceId: WorkspaceId;
    digest: string;
    body: Uint8Array;
    filePrefix: string;
  }): Promise<CostCsvExportResponse> {
    z.string().regex(/^[a-z0-9-]+$/).parse(filePrefix);
    const safeWorkspace = WorkspaceIdSchema.parse(workspaceId);
    const safeDigest = DigestSchema.parse(digest);
    const exportId = UuidSchema.parse(randomUUID());
    const createdAt = now();
    const expiresAt = new Date(
      createdAt.getTime() + EXPORT_EXPIRY_SECONDS * 1_000,
    );
    const fileName = `${filePrefix}-${createdAt.toISOString().slice(0, 10)}.csv`;
    const key = `exports/${safeWorkspace}/${safeDigest}/${exportId}.csv`;

    await sendS3(
      dependencies.s3,
      new PutObjectCommand({
        Bucket: dependencies.bucket,
        Key: key,
        Body: body,
        ContentType: 'text/csv; charset=utf-8',
        ContentDisposition: `attachment; filename="${fileName}"`,
        ServerSideEncryption: 'AES256',
        Metadata: {
          schemaVersion: '1',
          expiresAtEpoch: String(Math.floor(expiresAt.getTime() / 1_000)),
        },
      }),
    );
    const downloadUrl = await presignGet({
      bucket: dependencies.bucket,
      key,
      expiresIn: EXPORT_EXPIRY_SECONDS,
    });
    return {
      downloadUrl,
      expiresAt: expiresAt.toISOString(),
      fileName,
    };
  }

  return { store };
}
