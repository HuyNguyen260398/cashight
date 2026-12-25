/**
 * Deterministic parser for TPBank Vietnamese credit-card PDF statements.
 *
 * NO LLM is involved. Pure regex / string logic over the text extracted by
 * `pdf-parse`. Must run on the Node runtime (pdf-parse is Node-only).
 *
 * PCI: the full / BIN PAN (e.g. `498796xxxxxx9674`) is masked to its last 4
 * digits IMMEDIATELY after text extraction and never stored, returned, or
 * logged. Only `cardLast4` survives into the output.
 */

// MUST precede the `pdf-parse` import: pdfjs-dist (its engine) references
// `DOMMatrix` while its module body evaluates. On the Amplify Lambda the native
// `@napi-rs/canvas` that would supply it cannot load, so we install the globals
// ourselves first. See ../pdf-dom-polyfill.ts for the full story.
import '../pdf-dom-polyfill';
import { extractPdfText } from './pdf-text';
import { categorize, normalizeMerchant, stripDiacritics } from '../categorize';
import {
  StatementSchema,
  type Statement,
  type Transaction,
} from '../schemas';

/** Currencies the schema accepts; used to recognise the currency token. */
const CURRENCY_TOKENS = [
  'VND',
  'USD',
  'HKD',
  'EUR',
  'GBP',
  'JPY',
  'SGD',
  'AUD',
  'CAD',
] as const;
type Currency = (typeof CURRENCY_TOKENS)[number];
const CURRENCY_ALT = CURRENCY_TOKENS.join('|');

/**
 * A full transaction row, after re-joining any wrapped physical lines:
 *   txnDate postDate description CURRENCY originalAmount amountVnd
 * Dates are DD/MM/YYYY; the two trailing numbers are VND-formatted (or a
 * decimal for foreign original amounts).
 */
const ROW_RE = new RegExp(
  `^(\\d{2}/\\d{2}/\\d{4})\\s+(\\d{2}/\\d{2}/\\d{4})\\s+(.+?)\\s+(${CURRENCY_ALT})\\s+([\\d.,]+)\\s+([\\d.,]+)\\s*$`,
);

/** A line that begins a transaction row (the double-date prefix). */
const ROW_START_RE = /^\d{2}\/\d{2}\/\d{4}\s+\d{2}\/\d{2}\/\d{4}\s/;

/** Header field patterns (full PAN deliberately captured only to mask it). */
const HEADER = {
  statementDate: /Statement Date\s+(\d{2}\/\d{2}\/\d{4})/,
  cardNumber: /Card Number\s+(\S+)/,
  previousBalance: /Last Month Balance\s+VND\s+([\d.]+)/,
  statementBalance: /Statement Balance\s+VND\s+([\d.]+)/,
  minimumPayment: /Minimum Payment\s+VND\s+([\d.]+)/,
  paymentDueDate: /Payment Due Date\s+(\d{2}\/\d{2}\/\d{4})/,
  creditLimit: /Credit Limit:\s+VND\s+([\d.]+)/,
} as const;

type Section = 'INSTALLMENTS' | 'CASHBACK' | 'SPEND' | 'FEES';

/**
 * Section total lines. Each one sits BELOW the rows it describes, and TPBank
 * leaves the line out when a section is empty that month (e.g. no cashback), so
 * a row's section is only known from the next line that closes it.
 */
const SECTION_END_MARKERS: ReadonlyArray<{ marker: string; section: Section }> = [
  { marker: 'Giao dịch trả góp trong kỳ', section: 'INSTALLMENTS' },
  { marker: 'Giá trị hoàn tiền kỳ này', section: 'CASHBACK' },
  { marker: 'Giá trị giao dịch thẻ kỳ này', section: 'SPEND' },
  // The closing balance: ends the fee rows and the whole table.
  { marker: 'Dư nợ sao kê', section: 'FEES' },
];

/**
 * Fee rows charged for a purchase at a foreign merchant; the captured remainder
 * is the merchant name. TPBank has used both wordings. Match it against text
 * without diacritics.
 */
export const FOREIGN_FEE_RE =
  /^Phi (?:xu ly GD quoc te|quan ly giao dich dong Viet Nam tai (?:cac )?don vi chap nhan the nuoc ngoai) (.+)$/i;

/** A purchase converted to installments: the bank credits the purchase back. */
export const CONVERSION_RE = /^Giao dich chuyen doi tra gop/i;

/**
 * An installment plan paid off early. TPBank lists the remaining balance among
 * the purchases, though the purchase itself was already counted. It is the only
 * VND row there that charges less than the original price printed beside it.
 */
export function isEarlyPayoff(
  t: Pick<Transaction, 'currency' | 'originalAmount' | 'amountVnd'>,
): boolean {
  return t.currency === 'VND' && t.amountVnd > 0 && t.amountVnd < t.originalAmount;
}

/** Parse a Vietnamese-formatted VND integer: strip dots/commas, parseInt. */
function parseVnd(raw: string): number {
  return parseInt(raw.replace(/[.,]/g, ''), 10);
}

/** Convert DD/MM/YYYY -> YYYY-MM-DD. */
function toIsoDate(ddmmyyyy: string): string {
  const [dd, mm, yyyy] = ddmmyyyy.split('/');
  return `${yyyy}-${mm}-${dd}`;
}

/** Match a required header field; throw a clear error if absent. */
function requireMatch(text: string, re: RegExp, label: string): string {
  const m = text.match(re);
  if (!m) throw new Error(`TPBank parser: could not find "${label}" in header`);
  return m[1];
}

interface ParsedRow {
  txnDate: string;
  postDate: string;
  rawDesc: string;
  currency: Currency;
  originalAmountStr: string;
  amountVndStr: string;
  section: Section;
}

/**
 * Walk physical lines, re-joining wrapped rows, and emit one ParsedRow per
 * transaction tagged with the section it belongs to. Completed rows wait until
 * a section total line closes them; page-break / opening-balance noise is
 * naturally skipped because it never starts with a double-date and only appears
 * after a buffered row has already completed.
 */
function extractRows(text: string): ParsedRow[] {
  const lines = text.split('\n');
  const rows: ParsedRow[] = [];
  let open: Array<Omit<ParsedRow, 'section'>> = [];
  let buffer = '';

  // The transaction table begins after the opening-balance line
  // "Last Month Balance 17.184.741" (no VND token, distinct from the header
  // field). Markers like "Dư nợ sao kê" also appear in the header block, so we
  // must not start scanning until the table proper. Skip every line up to and
  // including the opening-balance line.
  const tableStart = lines.findIndex((l) =>
    /^Last Month Balance\s+[\d.]+\s*$/.test(l.trim()),
  );
  const scanLines = tableStart === -1 ? lines : lines.slice(tableStart + 1);

  for (const rawLine of scanLines) {
    const line = rawLine.trim();

    const end = SECTION_END_MARKERS.find(({ marker }) => line.includes(marker));
    if (end) {
      // A half-read row here never completed; drop it. The balance check in
      // parseTPBankStatementFromText then rejects the statement.
      buffer = '';
      rows.push(...open.map((row) => ({ ...row, section: end.section })));
      open = [];
      if (end.section === 'FEES') break;
      continue;
    }

    if (!buffer) {
      // Only a line beginning with the double-date can start a row.
      if (!ROW_START_RE.test(line)) continue;
      buffer = line;
    } else {
      buffer = `${buffer} ${line}`.replace(/\s+/g, ' ').trim();
    }

    const m = buffer.match(ROW_RE);
    if (m) {
      open.push({
        txnDate: m[1],
        postDate: m[2],
        rawDesc: m[3].trim(),
        currency: m[4] as Currency,
        originalAmountStr: m[5],
        amountVndStr: m[6],
      });
      buffer = '';
    }
  }

  if (open.length > 0) {
    throw new Error(
      `TPBank parser: ${open.length} row(s) are not closed by a section total line`,
    );
  }
  return rows;
}

/** Build the set of foreign-fee merchant strings from the FEES rows. */
function buildForeignFeeMerchants(rows: ParsedRow[]): string[] {
  const merchants: string[] = [];
  for (const row of rows) {
    if (row.section !== 'FEES') continue;
    const merchant = stripDiacritics(row.rawDesc).match(FOREIGN_FEE_RE)?.[1];
    if (merchant) merchants.push(merchant.trim());
  }
  return merchants;
}

/**
 * Parse a TPBank statement from already-extracted PDF text. The dispatcher
 * extracts once, detects the bank, then calls this — no second extraction.
 */
export function parseTPBankStatementFromText(text: string): Statement {
  // --- PCI: mask the PAN immediately, derive cardLast4, then drop the rest. ---
  const rawCardNumber = requireMatch(text, HEADER.cardNumber, 'Card Number');
  const last4Match = rawCardNumber.match(/(\d{4})\D*$/);
  if (!last4Match) {
    throw new Error('TPBank parser: could not derive cardLast4 from card number');
  }
  const cardLast4 = last4Match[1];

  // --- Header fields ---
  const statementDate = toIsoDate(
    requireMatch(text, HEADER.statementDate, 'Statement Date'),
  );
  const paymentDueDate = toIsoDate(
    requireMatch(text, HEADER.paymentDueDate, 'Payment Due Date'),
  );
  const previousBalance = parseVnd(
    requireMatch(text, HEADER.previousBalance, 'Last Month Balance'),
  );
  const statementBalance = parseVnd(
    requireMatch(text, HEADER.statementBalance, 'Statement Balance'),
  );
  const minimumPayment = parseVnd(
    requireMatch(text, HEADER.minimumPayment, 'Minimum Payment'),
  );
  const creditLimit = parseVnd(
    requireMatch(text, HEADER.creditLimit, 'Credit Limit'),
  );

  // --- Transaction rows ---
  const parsedRows = extractRows(text);
  const foreignFeeMerchants = buildForeignFeeMerchants(parsedRows);

  const transactions: Transaction[] = [];
  let totalSpend = 0;
  let totalInstallments = 0;
  let totalCashbackMagnitude = 0;
  let totalFeesAndInterest = 0;

  for (const row of parsedRows) {
    const { rawDesc, currency, section } = row;

    // amountVnd: always the 2nd number (VND). Strip dots; signed below.
    const amountVndMagnitude = parseVnd(row.amountVndStr);

    // originalAmount: 1st number, in the row's currency. Non-negative.
    const originalAmount =
      currency === 'VND'
        ? parseVnd(row.originalAmountStr)
        : parseFloat(row.originalAmountStr);

    const rowCategory = categorize(rawDesc);
    const isConversion = CONVERSION_RE.test(stripDiacritics(rawDesc));
    // Payments sit at the top of the table, in whichever section comes first.
    const isPayment = rowCategory === 'Payment';
    const isPayoff =
      section === 'SPEND' &&
      !isPayment &&
      !isConversion &&
      isEarlyPayoff({ currency, originalAmount, amountVnd: amountVndMagnitude });
    const category = isPayoff ? 'Installments' : rowCategory;
    const isInstallment = category === 'Installments' && !isConversion;
    const isCashback = section === 'CASHBACK' && !isPayment;
    const isCredit = isPayment || isConversion || isCashback;
    const amountVnd = isCredit ? -amountVndMagnitude : amountVndMagnitude;

    // isInternational: true for foreign-currency rows, or spend rows whose
    // description matches a foreign-fee merchant. Non-spend rows stay false
    // unless their currency is non-VND.
    let isInternational = currency !== 'VND';
    if (!isInternational && section === 'SPEND') {
      const lowerDesc = stripDiacritics(rawDesc).toLowerCase();
      isInternational = foreignFeeMerchants.some((m) =>
        lowerDesc.includes(m.toLowerCase()),
      );
    }

    // Tally totals per section. Payments and conversion credits
    // belong to none of them.
    if (isPayment || isConversion) {
      // no-op
    } else if (isInstallment) {
      totalInstallments += amountVndMagnitude;
    } else if (isCashback) {
      totalCashbackMagnitude += amountVndMagnitude;
    } else if (section === 'SPEND') {
      totalSpend += amountVndMagnitude;
    } else if (section === 'FEES') {
      totalFeesAndInterest += amountVndMagnitude;
    }

    transactions.push({
      date: toIsoDate(row.txnDate),
      postingDate: toIsoDate(row.postDate),
      description: normalizeMerchant(rawDesc),
      currency,
      originalAmount,
      amountVnd,
      category,
      isInstallment,
      isInternational,
    });
  }

  // Opening balance plus every signed row must give the closing balance. If it
  // does not, a row was missed or read with the wrong sign: fail loudly rather
  // than store a wrong statement.
  const computedBalance = transactions.reduce(
    (sum, t) => sum + t.amountVnd,
    previousBalance,
  );
  if (computedBalance !== statementBalance) {
    throw new Error(
      `TPBank parser: rows do not reconcile with the statement balance (off by ${computedBalance - statementBalance})`,
    );
  }

  const rawStatement: Statement = {
    bank: 'TPBank',
    cardLast4,
    statementDate,
    paymentDueDate,
    creditLimit,
    totals: {
      previousBalance,
      statementBalance,
      minimumPayment,
      totalSpend,
      totalInstallments,
      totalCashback: totalCashbackMagnitude,
      totalFeesAndInterest,
    },
    transactions,
  };

  return StatementSchema.parse(rawStatement);
}

/**
 * Parse a TPBank statement straight from a PDF buffer. Retained for the
 * verification script and the fixture tests; the upload path goes through
 * `parseStatementPdf` in ./index.ts instead.
 */
export async function parseTPBankStatement(
  buffer: Buffer,
  password?: string,
): Promise<Statement> {
  const { text } = await extractPdfText(buffer, password ? [password] : []);
  return parseTPBankStatementFromText(text);
}
