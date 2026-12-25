/**
 * Pure aggregation helpers for the expense-tracker dashboard.
 *
 * All functions are side-effect-free: they take a Statement, return new
 * arrays/numbers, and never mutate inputs, perform I/O, or log anything.
 *
 * Reused by the Step 08 vitest suite — do not change signatures without
 * updating those tests.
 */

import { installmentMerchant } from './categorize';
import type { Statement, Transaction } from './schemas';

/**
 * Categories that are NOT considered spend for `totalSpend` / `cumulativeByDay`.
 * Installments and Fees & Interest have their own slices in `byCategory` but
 * are excluded from the "pure spend" total.
 */
export const NON_SPEND = new Set([
  'Installments',
  'Cashback',
  'Fees & Interest',
  'Payment',
]);

/**
 * Sum of amountVnd for SPEND transactions only:
 * category NOT in NON_SPEND AND amountVnd > 0.
 */
export function totalSpend(s: Statement): number {
  return s.transactions.reduce((sum, t) => {
    if (!NON_SPEND.has(t.category) && t.amountVnd > 0) {
      return sum + t.amountVnd;
    }
    return sum;
  }, 0);
}

/**
 * The statement's rows without purchases that were converted to installments.
 *
 * The bank lists such a purchase in full, credits the same amount back, and
 * bills it monthly. The charts skip credits, so keeping the purchase would
 * count it twice. Each credit cancels one earlier purchase of exactly its
 * amount: the one whose merchant it names, else the most recent. With no
 * match, every row is kept.
 */
function withoutConvertedPurchases(s: Statement): Transaction[] {
  const cancelled = new Set<Transaction>();
  for (const credit of s.transactions) {
    if (credit.category !== 'Installments' || credit.amountVnd >= 0) continue;
    const candidates = s.transactions
      .filter(
        (t) =>
          t.amountVnd === -credit.amountVnd &&
          !NON_SPEND.has(t.category) &&
          t.date <= credit.date &&
          !cancelled.has(t),
      )
      .sort((a, b) => b.date.localeCompare(a.date));
    const match =
      candidates.find((t) => credit.description.includes(t.description)) ?? candidates[0];
    if (match) cancelled.add(match);
  }
  return s.transactions.filter((t) => !cancelled.has(t));
}

/**
 * Group ALL positive-amountVnd transactions by category.
 * This INCLUDES Installments and Fees & Interest as their own slices;
 * it EXCLUDES the negative credits (Payment / Cashback) and purchases that
 * were converted to installments, so it can sum to less than `totalSpend`.
 * Returns entries sorted by value descending.
 */
export function byCategory(
  s: Statement,
): Array<{ category: string; value: number }> {
  const map = new Map<string, number>();

  for (const t of withoutConvertedPurchases(s)) {
    if (t.amountVnd <= 0) continue; // skip credits (Payment, Cashback)
    map.set(t.category, (map.get(t.category) ?? 0) + t.amountVnd);
  }

  return Array.from(map.entries())
    .map(([category, value]) => ({ category, value }))
    .sort((a, b) => b.value - a.value);
}

/**
 * Pick the category a merchant's spend mostly falls under.
 *
 * One description can carry rows in more than one category, so the winner is
 * the category holding the most VND. Ties break on category name so the colour
 * a merchant gets is stable across renders rather than dependent on Map
 * insertion order.
 */
export function dominantCategory(byCategoryVnd: Map<string, number>): string {
  let best = '';
  let bestValue = -Infinity;
  for (const [category, value] of byCategoryVnd) {
    if (value > bestValue || (value === bestValue && category < best)) {
      best = category;
      bestValue = value;
    }
  }
  return best;
}

/**
 * Group positive-amountVnd transactions by normalized description (merchant),
 * EXCLUDING category 'Fees & Interest' (shows where money actually went:
 * spend + installments, with converted purchases counted only as their
 * installments, and one shop's installments combined). Sort descending and return the top n entries.
 *
 * `categories` carries the per-category split so callers can merge across
 * statements before choosing a colour; `category` is the dominant one for a
 * single statement.
 */
export function topMerchants(
  s: Statement,
  n: number,
): Array<{
  merchant: string;
  value: number;
  category: string;
  categories: Map<string, number>;
}> {
  const map = new Map<string, number>();
  const categories = new Map<string, Map<string, number>>();

  for (const t of withoutConvertedPurchases(s)) {
    if (t.amountVnd <= 0) continue;           // skip credits
    if (t.category === 'Fees & Interest') continue; // exclude fee rows
    const merchant = t.category === 'Installments' ? installmentMerchant(t.description) : t.description;
    map.set(merchant, (map.get(merchant) ?? 0) + t.amountVnd);

    const split = categories.get(merchant) ?? new Map<string, number>();
    split.set(t.category, (split.get(t.category) ?? 0) + t.amountVnd);
    categories.set(merchant, split);
  }

  return Array.from(map.entries())
    .map(([merchant, value]) => {
      const split = categories.get(merchant) ?? new Map<string, number>();
      return {
        merchant,
        value,
        category: dominantCategory(split),
        categories: split,
      };
    })
    .sort((a, b) => b.value - a.value)
    .slice(0, n);
}

/**
 * Cumulative spend over time.
 *
 * Takes SPEND transactions (same filter as totalSpend: category NOT in
 * NON_SPEND AND amountVnd > 0), groups by the full ISO `date` string
 * (YYYY-MM-DD), sums per day, sorts chronologically, then emits a running
 * cumulative total.
 *
 * The full ISO date is used (not day-of-month) because transactions can span
 * multiple calendar months within a single statement.
 */
export function cumulativeByDay(
  s: Statement,
): Array<{ date: string; cumulative: number }> {
  const dailyMap = new Map<string, number>();

  for (const t of s.transactions) {
    if (NON_SPEND.has(t.category) || t.amountVnd <= 0) continue;
    dailyMap.set(t.date, (dailyMap.get(t.date) ?? 0) + t.amountVnd);
  }

  const days = Array.from(dailyMap.entries()).sort(([a], [b]) =>
    a.localeCompare(b),
  );

  let running = 0;
  return days.map(([date, amount]) => {
    running += amount;
    return { date, cumulative: running };
  });
}
