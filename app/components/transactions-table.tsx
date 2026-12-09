'use client';

import { useCollection } from '@cloudscape-design/collection-hooks';
import Box from '@cloudscape-design/components/box';
import Header from '@cloudscape-design/components/header';
import SpaceBetween from '@cloudscape-design/components/space-between';
import Pagination from '@cloudscape-design/components/pagination';
import Table, { type TableProps } from '@cloudscape-design/components/table';
import type { Transaction } from '@/lib/schemas';
import { formatVND } from '@/lib/format';
import { CategoryLabel } from './category-label';
import { PAGINATION_LABELS } from './table-labels';
import { CardList, formatDayHeader } from './mobile/card-list';
import { SortSelect } from './mobile/sort-select';
import { descendingFirst } from './table-sorting';
import { useIsPhone } from '@/frontend/lib/device';

const PAGE_SIZE = 10;
const SORT_KINDS = { date: 'time', category: 'text', amountVnd: 'number' } as const;

const COLUMNS: TableProps.ColumnDefinition<Transaction>[] = [
  { id: 'date', header: 'Date', cell: (t) => t.date, sortingField: 'date' },
  { id: 'description', header: 'Description', cell: (t) => t.description },
  { id: 'category', header: 'Category', cell: (t) => <CategoryLabel category={t.category} />, sortingField: 'category' },
  {
    id: 'amount',
    header: 'Amount',
    // Credits (negative) read as money coming back.
    cell: (t) => (
      <Box textAlign="right" fontWeight="bold" color={t.amountVnd < 0 ? 'text-status-success' : 'inherit'}>
        {formatVND(t.amountVnd)}
      </Box>
    ),
    sortingField: 'amountVnd',
  },
];

export function TransactionsTable({ transactions }: { transactions: Transaction[] }) {
  const { items, collectionProps, paginationProps, actions } = useCollection(transactions, {
    sorting: { defaultState: { sortingColumn: COLUMNS[0], isDescending: true } },
    pagination: { pageSize: PAGE_SIZE },
  });

  const isPhone = useIsPhone();

  if (isPhone) {
    const byDate = collectionProps.sortingColumn?.sortingField === 'date';
    const description = 'Recent statement lines for the selected period.';
    return (
      <CardList
        items={items}
        groupBy={byDate ? (t) => formatDayHeader(t.date) : undefined}
        cardFor={(t) => ({
          key: `${t.date}|${t.description}|${t.amountVnd}|${items.indexOf(t)}`,
          title: t.description,
          amount: (
            <Box fontWeight="bold" color={t.amountVnd < 0 ? 'text-status-success' : 'inherit'}>
              {formatVND(t.amountVnd)}
            </Box>
          ),
          detail: (
            <>
              <CategoryLabel category={t.category} />
              {byDate ? null : ` · ${t.date}`}
            </>
          ),
        })}
        empty={<Box textAlign="center" color="inherit">No transactions in this period</Box>}
        header={
          <SpaceBetween size="xs">
            <Header description={description}>Transactions</Header>
            <SortSelect
              columns={COLUMNS}
              kinds={SORT_KINDS}
              sortingColumn={collectionProps.sortingColumn}
              sortingDescending={collectionProps.sortingDescending}
              setSorting={actions.setSorting}
            />
            <Pagination {...paginationProps} ariaLabels={PAGINATION_LABELS} />
          </SpaceBetween>
        }
      />
    );
  }

  return (
    <Table
      {...collectionProps}
      variant="container"
      columnDefinitions={COLUMNS}
      items={items}
      onSortingChange={descendingFirst(collectionProps.sortingColumn, actions.setSorting)}
      header={<Header description="Recent statement lines for the selected period.">Transactions</Header>}
      pagination={<Pagination {...paginationProps} ariaLabels={PAGINATION_LABELS} />}
      empty={<Box textAlign="center" color="inherit">No transactions in this period</Box>}
    />
  );
}
