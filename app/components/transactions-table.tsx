'use client';

import { useMemo, useState } from 'react';
import { useCollection } from '@cloudscape-design/collection-hooks';
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import Header from '@cloudscape-design/components/header';
import Select from '@cloudscape-design/components/select';
import SpaceBetween from '@cloudscape-design/components/space-between';
import Pagination from '@cloudscape-design/components/pagination';
import Table, { type TableProps } from '@cloudscape-design/components/table';
import TextFilter from '@cloudscape-design/components/text-filter';
import { stripDiacritics } from '@cashight/domain/categorize';
import type { Transaction } from '@/lib/schemas';
import { formatVND } from '@/lib/format';
import { CategoryLabel } from './category-label';
import { PAGINATION_LABELS } from './table-labels';
import { CardList, formatDayHeader } from './mobile/card-list';
import { SortSelect } from './mobile/sort-select';
import { descendingFirst } from './table-sorting';
import { useIsPhone } from '@/frontend/lib/device';

const PAGE_SIZE = 10;
const ALL_CATEGORIES = { value: '', label: 'All categories' };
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

function searchable(text: string): string {
  return stripDiacritics(text).toLowerCase();
}

export function TransactionsTable({ transactions }: { transactions: Transaction[] }) {
  const [chosenCategory, setCategory] = useState('');
  const categories = useMemo(() => [...new Set(transactions.map((t) => t.category))].sort(), [transactions]);
  // Another period may not have the chosen category; show everything then.
  const category = categories.includes(chosenCategory) ? chosenCategory : '';
  const inCategory = useMemo(
    () => (category ? transactions.filter((t) => t.category === category) : transactions),
    [transactions, category],
  );

  const { items, collectionProps, filterProps, filteredItemsCount, paginationProps, actions } = useCollection(inCategory, {
    filtering: {
      // Typing "dien may" finds "Điện Máy".
      filteringFunction: (t, text) => searchable(t.description).includes(searchable(text.trim())),
    },
    sorting: { defaultState: { sortingColumn: COLUMNS[0], isDescending: true } },
    pagination: { pageSize: PAGE_SIZE },
  });

  const isPhone = useIsPhone();

  const filtered = category !== '' || filterProps.filteringText.trim() !== '';
  const matches = filteredItemsCount ?? 0;
  const counter = filtered ? `(${matches})` : undefined;
  const search = (
    <TextFilter
      {...filterProps}
      filteringPlaceholder="Search descriptions"
      filteringAriaLabel="Search transactions"
      filteringClearAriaLabel="Clear search"
      countText={`${matches} ${matches === 1 ? 'match' : 'matches'}`}
    />
  );
  const categorySelect = (
    <Select
      data-testid="category-filter"
      ariaLabel="Filter by category"
      selectedOption={category ? { value: category, label: category } : ALL_CATEGORIES}
      options={[ALL_CATEGORIES, ...categories.map((c) => ({ value: c, label: c }))]}
      onChange={({ detail }) => {
        setCategory(detail.selectedOption.value ?? '');
        actions.setCurrentPage(1);
      }}
    />
  );
  const empty = (
    <Box textAlign="center" color="inherit">
      {filtered ? (
        <SpaceBetween size="xs">
          <span>No matching transactions</span>
          <Button
            onClick={() => {
              setCategory('');
              actions.setFiltering('');
            }}
          >
            Clear filters
          </Button>
        </SpaceBetween>
      ) : (
        'No transactions in this period'
      )}
    </Box>
  );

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
        empty={empty}
        header={
          <SpaceBetween size="xs">
            <Header description={description} counter={counter}>Transactions</Header>
            <SortSelect
              columns={COLUMNS}
              kinds={SORT_KINDS}
              sortingColumn={collectionProps.sortingColumn}
              sortingDescending={collectionProps.sortingDescending}
              setSorting={actions.setSorting}
            />
            {categorySelect}
            {search}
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
      header={
        <Header description="Recent statement lines for the selected period." counter={counter}>
          Transactions
        </Header>
      }
      pagination={<Pagination {...paginationProps} ariaLabels={PAGINATION_LABELS} />}
      filter={
        <div className="table-filters">
          <div className="table-filters-search">{search}</div>
          <div className="table-filters-select">{categorySelect}</div>
        </div>
      }
      empty={empty}
    />
  );
}
