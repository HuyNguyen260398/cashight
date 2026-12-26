/**
 * Shared formatting utilities for the expense-tracker dashboard.
 * Pure module — no React, no side effects.
 */

const vndFormatter = new Intl.NumberFormat('vi-VN', {
  style: 'currency',
  currency: 'VND',
  maximumFractionDigits: 0,
});

/**
 * Format a number as a Vietnamese Dong currency string.
 * Example: 18000000 → "18.000.000 ₫"
 */
export function formatVND(n: number): string {
  return vndFormatter.format(n);
}

/**
 * Format a non-negative number as a compact Vietnamese Dong string for chart
 * axis ticks. Negative values fall through to the raw-number branch and are
 * not handled gracefully — this function is intentionally designed for
 * non-negative spend magnitudes only.
 *
 * Examples: 18000000 → "18M ₫", 2500000 → "2.5M ₫", 500000 → "500K ₫", 999 → "999 ₫"
 */
export function formatVNDCompact(value: number): string {
  const millions = () => `${(value / 1_000_000).toFixed(1).replace(/\.0$/, '')}M ₫`;
  if (value >= 1_000_000) return millions();
  if (value >= 1_000) {
    // Guard the K→M boundary: values in [999_500, 999_999] round to "1000K",
    // which should read "1M" instead.
    const k = Math.round(value / 1_000);
    return k >= 1_000 ? millions() : `${k}K ₫`;
  }
  return `${value} ₫`;
}

/**
 * Format an ISO date as a day-first English medium date, to match the English
 * labels around it ("As of …", "Uploaded …"). Currency stays vi-VN; dates used
 * vi-VN too and read as "As of ngày 21 thg 11, 2026".
 * Example: "2026-05-15" → "15 May 2026"
 */
export function formatDate(iso: string): string {
  return new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium' }).format(new Date(iso));
}
