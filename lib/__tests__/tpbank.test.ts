/**
 * Vitest suite for @cashight/domain/parsers/tpbank.
 *
 * Uses the gitignored May 2026 sample PDF as the real-fixture acceptance test.
 * CI skips the fixture-dependent suites because test-pdfs/ is gitignored.
 */

import fs from 'fs';
import { describe, it, expect, beforeAll } from 'vitest';
import { parseTPBankStatement } from '@cashight/domain/parsers/tpbank';
import type { Statement } from '@cashight/domain/schemas';
import { expectations, pdfPasswords, privatePdf } from '../../scripts/private-fixtures';

const pdfPath = privatePdf('tpbank');
const expected = expectations?.tpbank;

// A password-protected sample exercises the decrypt-and-retry path. Both the
// file and its password are local only, so CI skips this suite.
const protectedPdfPath = privatePdf('tpbankProtected');
const pdfPassword = process.env.PDF_PASSWORD ?? pdfPasswords()[0];
const canTestProtected = !!protectedPdfPath && !!pdfPassword;

// ---------------------------------------------------------------------------
// Unprotected PDF — the optional password arg must not disturb the parse path.
// ---------------------------------------------------------------------------

describe.skipIf(!pdfPath)('parseTPBankStatement — unprotected PDF', () => {
  let stmt: Statement;

  beforeAll(async () => {
    stmt = await parseTPBankStatement(fs.readFileSync(pdfPath!));
  });

  it('returns the expected cardLast4', () => {
    expect(stmt.cardLast4).toBe(expected!.cardLast4);
  });

  it('returns the expected statementBalance', () => {
    expect(stmt.totals.statementBalance).toBe(expected!.totals.statementBalance);
  });

  it('returns the expected totalSpend', () => {
    expect(stmt.totals.totalSpend).toBe(expected!.totals.totalSpend);
  });

  it('returns the expected totalCashback', () => {
    expect(stmt.totals.totalCashback).toBe(expected!.totals.totalCashback);
  });
});

// An unused password arg (the PDF is not protected, so PasswordException never
// fires) must leave the result identical — proving the retry path is inert when
// it isn't needed.
describe.skipIf(!pdfPath)('parseTPBankStatement — unprotected PDF with unused password', () => {
  it('parses unchanged when a password arg is supplied', async () => {
    const stmt = await parseTPBankStatement(fs.readFileSync(pdfPath!), 'some-password');
    expect(stmt.cardLast4).toBe(expected!.cardLast4);
    expect(stmt.totals.statementBalance).toBe(expected!.totals.statementBalance);
  });
});

// Regression: the retry path must NOT reuse the Uint8Array from the first
// (unprotected) attempt — pdf.js transfers ownership and detaches it, so reusing
// it throws "DataCloneError: Cannot transfer object of unsupported type".
describe.skipIf(!canTestProtected)('parseTPBankStatement — password-protected PDF', () => {
  it('decrypts and parses with the password', async () => {
    const stmt = await parseTPBankStatement(fs.readFileSync(protectedPdfPath!), pdfPassword);
    expect(stmt.cardLast4).toMatch(/^\d{4}$/);
    expect(stmt.transactions.length).toBeGreaterThan(0);
    // This month has a purchase converted to installments. Its rows must still
    // add up to the closing balance, or the parser would have thrown.
    expect(stmt.transactions.some((t) => t.category === 'Installments' && t.amountVnd < 0)).toBe(true);
  });
});

// The dispatcher extracts text once and hands it to the parser, so the
// text-taking entry point must be exported independently of the buffer one.
describe('parseTPBankStatementFromText', () => {
  it('is exported and rejects text that is not a TPBank statement', async () => {
    const { parseTPBankStatementFromText } = await import(
      '@cashight/domain/parsers/tpbank'
    );
    expect(() => parseTPBankStatementFromText('not a statement')).toThrow(
      /could not find/i,
    );
  });
});
