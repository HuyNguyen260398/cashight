/**
 * Multi-statement aggregation engine.
 *
 * All functions are pure and side-effect-free — no I/O, no mutation.
 * Reuses byCategory/topMerchants/totalSpend/NON_SPEND from
 * dashboard-aggregations.ts to avoid duplicating filter rules.
 */

import { getDaysInMonth } from 'date-fns';
import { resolveBank, type BankCode } from './banks';
import type { Statement, Transaction } from './schemas';
import {
  NON_SPEND,
  byCategory as singleByCategory,
  dominantCategory,
  topMerchants as singleTopMerchants,
} from './dashboard-aggregations';
import { periodLabel, quarterOf, type PeriodSpec } from './period';

export type { PeriodSpec };

export interface AggregatedView {
  spec: PeriodSpec;
  label: string;
  statementCount: number;
  /**
   * Banks with a statement in this period, BEFORE the bank filter is applied —
   * this is what populates the dashboard dropdown, so filtering to one bank
   * must not make the others disappear from the list.
   *
   * Optional for the same reason as `latestStatement`: a cached SPA bundle
   * posting the older shape to /summaries must still validate.
   */
  availableBanks?: BankCode[];
  /**
   * The bank this view actually covers — the caller's choice, or the one
   * `resolveBank` picked when the URL named none. The dropdown renders from
   * this, so what is highlighted always matches what the numbers describe.
   *
   * Optional for the same reason as `availableBanks`.
   */
  selectedBank?: BankCode;
  totals: {
    totalSpend: number;
    totalInstallments: number;
    totalCashback: number;
    totalFeesAndInterest: number;
  };
  /**
   * The most recent statement in the period, or null when the period has none.
   *
   * Deliberately outside `totals`: every field in `totals` is a sum across the
   * period, but a statement balance is a point-in-time snapshot that already
   * includes whatever was carried over from earlier months. Summing balances
   * across a quarter would report debt that never existed, so the roll-up is
   * "what was owed as of the latest statement" instead.
   *
   * Optional, not just nullable: `/summaries` validates a client-posted view,
   * and a cached SPA bundle from before this field existed would otherwise be
   * rejected. `aggregate()` always sets it — readers should treat absent and
   * null the same way.
   */
  latestStatement?: { statementBalance: number; statementDate: string } | null;
  transactions: Transaction[];
  byCategory: Array<{ category: string; value: number; pct: number }>;
  /**
   * `category` is the merchant's dominant spending category, carried so the
   * bar chart can colour each merchant with the same hue its category has in
   * the pie. Optional for the same reason as `latestStatement`.
   */
  topMerchants: Array<{ merchant: string; value: number; category?: string }>;
  /**
   * Year/quarter views: monthly buckets derived from s.totals.totalSpend —
   * bars sum to totals.totalSpend.
   * Month view: daily buckets derived from transactions (category ∉ NON_SPEND,
   * amountVnd > 0), filtered to dates within the spec month — may NOT sum to
   * totals.totalSpend (statement billing period can include cross-month txns).
   */
  subPeriods: Array<{ label: string; value: number }>;
  /**
   * Same bucket structure as `subPeriods`, but values are installments rather
   * than spend.
   * Year/quarter views: monthly buckets from s.totals.totalInstallments —
   * bars sum to totals.totalInstallments.
   * Month view: daily buckets from transactions (isInstallment, amountVnd > 0),
   * by posting date within the spec month: `date` is the original purchase,
   * often months earlier.
   */
  installmentSubPeriods: Array<{ label: string; value: number }>;
}

/** Month abbreviations used for year/quarter subPeriod labels. */
const MONTH_ABBR = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

/** Derive { year, month } (1-based) from a statementDate "YYYY-MM-DD". */
function periodFrom(statementDate: string): { year: number; month: number } {
  const [y, m] = statementDate.split('-').map(Number);
  return { year: y, month: m };
}

/** Filter statements to only those that fall within the given period. */
export function filterStatements(
  statements: Statement[],
  spec: PeriodSpec,
): Statement[] {
  return statements.filter((s) => {
    const { year, month } = periodFrom(s.statementDate);
    if (year !== spec.year) return false;
    switch (spec.type) {
      case 'year':    return true;
      case 'quarter': return quarterOf(month) === spec.quarter;
      case 'month':   return month === spec.month;
    }
  });
}

/**
 * Build the zero-filled subPeriods array for a period spec + filtered
 * statements, for one of two metrics:
 *  - 'spend':        statement-level totalSpend / transaction-derived spend
 *  - 'installments': statement-level totalInstallments / installment txns
 *
 * Both metrics share the same bucket structure so their charts line up.
 */
function buildSubPeriods(
  filtered: Statement[],
  spec: PeriodSpec,
  metric: 'spend' | 'installments' = 'spend',
): Array<{ label: string; value: number }> {
  // Statement-level total for year/quarter monthly buckets.
  const statementTotal = (s: Statement) =>
    metric === 'spend' ? s.totals.totalSpend : s.totals.totalInstallments;
  // Transaction filter for the month view's daily buckets.
  const includeTxn = (t: Transaction) =>
    metric === 'spend'
      ? !NON_SPEND.has(t.category) && t.amountVnd > 0
      : t.isInstallment && t.amountVnd > 0;

  if (spec.type === 'year') {
    // 12 monthly buckets: Jan..Dec — each bucket value is the statement-level
    // total so the 12 bars sum to the matching AggregatedView total.
    return MONTH_ABBR.map((label, idx) => {
      const m = idx + 1; // 1-based month
      const value = filtered
        .filter((s) => periodFrom(s.statementDate).month === m)
        .reduce((sum, s) => sum + statementTotal(s), 0);
      return { label, value };
    });
  }

  if (spec.type === 'quarter') {
    // 3 monthly buckets for the quarter's months — each bucket value is the
    // statement-level total so the 3 bars sum to the matching total.
    const startMonth = (spec.quarter - 1) * 3 + 1; // Q1→1, Q2→4, Q3→7, Q4→10
    return [0, 1, 2].map((offset) => {
      const m = startMonth + offset;
      const label = MONTH_ABBR[m - 1];
      const value = filtered
        .filter((s) => periodFrom(s.statementDate).month === m)
        .reduce((sum, s) => sum + statementTotal(s), 0);
      return { label, value };
    });
  }

  // month: daily buckets 1..N — values are transaction-derived, filtered to
  // dates within the spec month.  These daily buckets may NOT sum to the
  // statement-level total because the billing period can include cross-month
  // transactions that land outside this month's date prefix.
  const { year, month } = spec;
  const daysInMonth = getDaysInMonth(new Date(year, month - 1));
  const mm = String(month).padStart(2, '0');
  const prefix = `${year}-${mm}-`;

  // Build a map of day → metric total
  const dayMap = new Map<number, number>();
  for (const s of filtered) {
    for (const t of s.transactions) {
      if (!includeTxn(t)) continue;
      // An installment's `date` is the original purchase; it is billed on
      // `postingDate`.
      const date = metric === 'installments' ? t.postingDate : t.date;
      if (!date.startsWith(prefix)) continue;
      const day = parseInt(date.slice(8, 10), 10);
      dayMap.set(day, (dayMap.get(day) ?? 0) + t.amountVnd);
    }
  }

  return Array.from({ length: daysInMonth }, (_, i) => {
    const d = i + 1;
    return { label: String(d), value: dayMap.get(d) ?? 0 };
  });
}

/** Merge per-statement byCategory results into a single sorted list with pct. */
function mergeByCategory(
  filtered: Statement[],
): Array<{ category: string; value: number; pct: number }> {
  const map = new Map<string, number>();
  for (const s of filtered) {
    for (const { category, value } of singleByCategory(s)) {
      map.set(category, (map.get(category) ?? 0) + value);
    }
  }
  const total = Array.from(map.values()).reduce((a, b) => a + b, 0);
  return Array.from(map.entries())
    .map(([category, value]) => ({
      category,
      value,
      pct: total === 0 ? 0 : value / total,
    }))
    .sort((a, b) => b.value - a.value);
}

/**
 * Merge per-statement topMerchants results, return top 10.
 *
 * The per-category split is merged alongside the totals so a merchant's
 * dominant category is decided across the whole period, not per statement —
 * otherwise a merchant could take one colour in a month view and another in
 * the year view that contains it.
 */
function mergeTopMerchants(
  filtered: Statement[],
): Array<{ merchant: string; value: number; category: string }> {
  const map = new Map<string, number>();
  const categories = new Map<string, Map<string, number>>();

  for (const s of filtered) {
    for (const merchant of singleTopMerchants(s, Number.MAX_SAFE_INTEGER)) {
      map.set(merchant.merchant, (map.get(merchant.merchant) ?? 0) + merchant.value);

      const split = categories.get(merchant.merchant) ?? new Map<string, number>();
      for (const [category, value] of merchant.categories) {
        split.set(category, (split.get(category) ?? 0) + value);
      }
      categories.set(merchant.merchant, split);
    }
  }

  return Array.from(map.entries())
    .map(([merchant, value]) => ({
      merchant,
      value,
      category: dominantCategory(categories.get(merchant) ?? new Map()),
    }))
    .sort((a, b) => b.value - a.value)
    .slice(0, 10);
}

export interface AggregateOptions {
  /**
   * Which bank to show. A view is always exactly one bank — never a combined
   * total across banks, because balances and totals from different cards do
   * not add up to anything meaningful.
   *
   *  - a BankCode: exactly that bank, even if it has no statements this period
   *  - null/undefined: resolved by `resolveBank` against the banks actually
   *    present in the period. The choice is reported back as `selectedBank`.
   */
  bank?: BankCode | null;
}

/** Roll up a list of statements for the given period into an AggregatedView. */
export function aggregate(
  statements: Statement[],
  spec: PeriodSpec,
  options: AggregateOptions = {},
): AggregatedView {
  const inPeriod = filterStatements(statements, spec);
  // Computed before the bank filter: the dropdown must keep offering every
  // bank in the period even while one of them is selected.
  const availableBanks = [...new Set(inPeriod.map((s) => s.bank))].sort();
  // Resolved here rather than at URL-parse time: picking a bank that has data
  // requires knowing what the period holds, which only this function does.
  const selectedBank = resolveBank(options.bank ?? null, availableBanks);
  const filtered = inPeriod.filter((s) => s.bank === selectedBank);

  const totals = filtered.reduce(
    (acc, s) => ({
      totalSpend: acc.totalSpend + s.totals.totalSpend,
      totalInstallments: acc.totalInstallments + s.totals.totalInstallments,
      totalCashback: acc.totalCashback + s.totals.totalCashback,
      totalFeesAndInterest:
        acc.totalFeesAndInterest + s.totals.totalFeesAndInterest,
    }),
    {
      totalSpend: 0,
      totalInstallments: 0,
      totalCashback: 0,
      totalFeesAndInterest: 0,
    },
  );

  // statementDate is a zero-padded YYYY-MM-DD, so lexicographic max is the
  // chronological max — no Date parsing needed.
  const latest = filtered.reduce<Statement | null>(
    (newest, s) =>
      newest === null || s.statementDate > newest.statementDate ? s : newest,
    null,
  );

  return {
    spec,
    label: periodLabel(spec),
    statementCount: filtered.length,
    availableBanks,
    selectedBank,
    totals,
    latestStatement: latest
      ? {
          statementBalance: latest.totals.statementBalance,
          statementDate: latest.statementDate,
        }
      : null,
    transactions: filtered.flatMap((s) => s.transactions),
    byCategory: mergeByCategory(filtered),
    topMerchants: mergeTopMerchants(filtered),
    subPeriods: buildSubPeriods(filtered, spec),
    installmentSubPeriods: buildSubPeriods(filtered, spec, 'installments'),
  };
}
