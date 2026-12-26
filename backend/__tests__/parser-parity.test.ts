import { readFile } from 'fs/promises';
import { describe, expect, it } from 'vitest';

import { parseTPBankStatement } from '@cashight/domain/parsers/tpbank';
import { expectations, privatePdf } from '../../scripts/private-fixtures';

const fixturePath = privatePdf('tpbank');
const expected = expectations?.tpbank;

describe.skipIf(!fixturePath)(
  'parser-worker parity (requires local fixture PDF)',
  () => {
    it('produces correct statement values from canonical fixture', async () => {
      const buffer = await readFile(fixturePath!);
      const statement = await parseTPBankStatement(buffer);

      expect(statement.cardLast4).toBe(expected!.cardLast4);
      expect(statement.totals.statementBalance).toBe(expected!.totals.statementBalance);
      expect(statement.totals.totalSpend).toBe(expected!.totals.totalSpend);
      expect(statement.totals.totalCashback).toBe(expected!.totals.totalCashback);
      expect(statement.transactions.length).toBe(expected!.transactionCount);
    });

    it('masks the full PAN — only cardLast4 survives', async () => {
      const buffer = await readFile(fixturePath!);
      const statement = await parseTPBankStatement(buffer);
      const serialized = JSON.stringify(statement);

      // Full 16-digit PAN pattern must not appear
      expect(serialized).not.toMatch(/\d{13,19}/);
      // cardLast4 is present and correct
      expect(statement.cardLast4).toBe(expected!.cardLast4);
    });
  },
);
