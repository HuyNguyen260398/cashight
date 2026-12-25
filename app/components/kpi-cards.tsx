'use client';

import Box from '@cloudscape-design/components/box';
import ColumnLayout from '@cloudscape-design/components/column-layout';
import Container from '@cloudscape-design/components/container';
import Header from '@cloudscape-design/components/header';
import { useIsPhone } from '@/frontend/lib/device';
import type { AggregatedView } from '@/lib/aggregations';
import { formatDate, formatVND } from '@/lib/format';

/**
 * An amount, unbreakable, then the currency sign. formatVND joins them with a
 * no-break space; a normal space here lets a narrow column wrap the ₫ sign
 * rather than the digits (which otherwise broke as "24.98 / 2.379 / ₫").
 */
function KpiValue({ value }: { value: string }) {
  const at = value.lastIndexOf('\u00a0');
  if (at === -1) return <span className="kpi-amount">{value}</span>;
  return (
    <>
      <span className="kpi-amount">{value.slice(0, at)}</span> {value.slice(at + 1)}
    </>
  );
}

export function KpiCards({ view }: { view: AggregatedView }) {
  const phone = useIsPhone();
  const { totals, byCategory, latestStatement } = view;
  const software =
    byCategory.find((c) => c.category === 'Software & Subscriptions')?.value ?? 0;

  const cards = [
    { title: 'Total Spend', value: formatVND(totals.totalSpend), helper: 'Includes purchases converted to installments' },
    {
      // A balance is a snapshot, not a sum, so for multi-statement periods this
      // is the latest statement's balance — the helper text says which one.
      title: 'Statement Balance',
      value: latestStatement ? formatVND(latestStatement.statementBalance) : '—',
      helper: latestStatement
        ? `As of ${formatDate(latestStatement.statementDate)}`
        : 'No statement in this period',
    },
    { title: 'Installments', value: formatVND(totals.totalInstallments), helper: 'Billed this period' },
    { title: 'Software & Subscriptions', value: formatVND(software), helper: 'Subscriptions this period' },
    { title: 'Fees & Interest', value: formatVND(totals.totalFeesAndInterest), helper: 'Charges and interest' },
    { title: 'Cashback', value: formatVND(totals.totalCashback), helper: 'Credits received' },
  ];

  return (
    <Container fitHeight header={<Header variant="h2">Overview</Header>}>
      <ColumnLayout columns={2} variant="text-grid" minColumnWidth={phone ? 120 : 180}>
        {cards.map((card) => (
          <div key={card.title}>
            <Box variant="awsui-key-label">{card.title}</Box>
            {/* awsui-value-large is 42px: on a phone's half-width column even an
                eight-digit amount does not fit, so phones use the 18px heading, where
                one still fits on a line with its ₫ sign. */}
            {phone ? (
              <Box fontSize="heading-m" fontWeight="bold">
                <KpiValue value={card.value} />
              </Box>
            ) : (
              <Box variant="awsui-value-large">
                <KpiValue value={card.value} />
              </Box>
            )}
            <Box variant="small" display="block" color="text-body-secondary">
              {card.helper}
            </Box>
          </div>
        ))}
      </ColumnLayout>
    </Container>
  );
}
