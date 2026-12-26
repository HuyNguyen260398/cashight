/**
 * Real statement PDFs and their expected numbers are personal, and this
 * repository is public. Both live only in the gitignored `test-pdfs/`:
 * `expected.json` names each PDF and holds the figures it must parse to.
 * Suites that need them skip themselves when the files are absent (CI).
 */
import fs from 'node:fs';
import path from 'node:path';

const DIR = path.resolve(__dirname, '../test-pdfs');

export interface ExpectedStatement {
  file: string;
  cardLast4: string;
  creditLimit: number;
  transactionCount: number;
  statementDate?: string;
  paymentDueDate?: string;
  totals: Record<string, number>;
}

interface PrivateExpectations {
  tpbank: ExpectedStatement;
  vib: ExpectedStatement;
  tpbankProtected?: { file: string };
  /** Personal values that must never appear in a tracked file. */
  neverPublish: string[];
}

const expectedPath = path.join(DIR, 'expected.json');

export const expectations: PrivateExpectations | undefined = fs.existsSync(expectedPath)
  ? (JSON.parse(fs.readFileSync(expectedPath, 'utf8')) as PrivateExpectations)
  : undefined;

/** Absolute path of a private PDF, or undefined when it is not on this machine. */
export function privatePdf(name: 'tpbank' | 'vib' | 'tpbankProtected'): string | undefined {
  const file = expectations?.[name]?.file;
  const full = file && path.join(DIR, file);
  return full && fs.existsSync(full) ? full : undefined;
}

/** Candidate PDF passwords from the environment or `.env.local`. */
export function pdfPasswords(): string[] {
  const envLocal = path.resolve(__dirname, '../.env.local');
  const text = fs.existsSync(envLocal) ? fs.readFileSync(envLocal, 'utf8') : '';
  const read = (name: string): string | undefined =>
    process.env[name] ||
    text.match(new RegExp(`^${name}=(.+)$`, 'm'))?.[1].trim().replace(/^(["'])(.*)\1$/, '$2');
  const map = read('PDF_PASSWORDS');
  const candidates = [
    ...(map ? (Object.values(JSON.parse(map)) as string[]) : []),
    read('PDF_PASSWORD'),
    read('VIB_PDF_PASSWORD'),
  ];
  return [...new Set(candidates.filter((p): p is string => Boolean(p)))];
}
