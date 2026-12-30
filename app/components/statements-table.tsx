'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useCollection } from '@cloudscape-design/collection-hooks';
import Badge from '@cloudscape-design/components/badge';
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import Link from '@cloudscape-design/components/link';
import Modal from '@cloudscape-design/components/modal';
import Pagination from '@cloudscape-design/components/pagination';
import SpaceBetween from '@cloudscape-design/components/space-between';
import Table, { type TableProps } from '@cloudscape-design/components/table';
import { shouldHandleClientSide } from '@/app/components/console/follow';
import { notify } from '@/app/components/console/notifications';
import { formatVND, formatDate } from '@/lib/format';
import { statementDashboardHref } from '@/frontend/lib/dashboard-routes';
import { bankShortName, type BankCode } from '@/lib/banks';
import { PAGINATION_LABELS } from './table-labels';
import { descendingFirst } from './table-sorting';
import { formatInvoiceMonth } from './aws-invoices/invoice-format';
import { HistoryList } from './mobile/history-list';
import { SortSelect } from './mobile/sort-select';
import { useIsPhone } from '@/frontend/lib/device';

export type StatementRow = {
  key: string;
  cardLast4: string;
  bank: BankCode;
  year: number;
  month: number;
  totalSpend: number;
  uploadedAt: string | null;
};

const PAGE_SIZE = 12;
const SORT_KINDS = { period: 'time', totalSpend: 'number' } as const;

const period = (row: StatementRow) => `${row.year}-${String(row.month).padStart(2, '0')}`;

export function StatementsTable({
  rows,
  onDelete,
}: {
  rows: StatementRow[];
  onDelete?: (key: string) => Promise<void>;
}) {
  const router = useRouter();
  const [deletingKey, setDeletingKey] = useState<string | null>(null);
  const [pending, setPending] = useState<StatementRow | null>(null);

  async function handleDelete(row: StatementRow) {
    setDeletingKey(row.key);
    try {
      if (onDelete) {
        await onDelete(row.key);
        setPending(null);
      } else {
        const { apiFetch } = await import('@/frontend/api/client');
        const { getPublicConfig } = await import('@/frontend/auth/config');
        const config = getPublicConfig();
        await apiFetch(`${config.apiBaseUrl}/statements/${encodeURIComponent(row.key)}`, { method: 'DELETE' });
        setPending(null);
        notify({ type: 'success', content: 'Statement deleted' });
        router.refresh();
      }
    } catch {
      notify({ type: 'error', content: 'Could not delete statement' });
    } finally {
      setDeletingKey(null);
    }
  }

  function dashboardLink(row: StatementRow) {
    const href = statementDashboardHref(row);
    return (
      <Link
        href={href}
        onFollow={(event) => {
          if (!shouldHandleClientSide({ detail: event.detail })) return;
          event.preventDefault();
          router.push(href);
        }}
      >
        {period(row)}
      </Link>
    );
  }

  const deleteButton = (row: StatementRow) => (
    <Button iconName="remove" disabled={deletingKey === row.key} onClick={() => setPending(row)}>
      Delete
    </Button>
  );

  const columns: TableProps.ColumnDefinition<StatementRow>[] = [
    { id: 'bank', header: 'Bank', cell: (row) => <Badge>{bankShortName(row.bank)}</Badge> },
    { id: 'card', header: 'Card', cell: (row) => <Badge color="grey">****{row.cardLast4}</Badge> },
    {
      id: 'period',
      header: 'Period',
      cell: (row) => dashboardLink(row),
      sortingComparator: (a, b) => a.year - b.year || a.month - b.month,
    },
    {
      id: 'totalSpend',
      header: 'Total spend',
      cell: (row) => <Box textAlign="right" fontWeight="bold">{formatVND(row.totalSpend)}</Box>,
      sortingField: 'totalSpend',
    },
    { id: 'uploaded', header: 'Uploaded', cell: (row) => (row.uploadedAt ? formatDate(row.uploadedAt) : '—') },
    {
      id: 'actions',
      header: 'Actions',
      cell: deleteButton,
    },
  ];

  const { items, collectionProps, paginationProps, actions } = useCollection(rows, {
    sorting: { defaultState: { sortingColumn: columns[2], isDescending: true } },
    pagination: { pageSize: PAGE_SIZE },
  });

  const isPhone = useIsPhone();
  // Two cards from one bank can share a month; only then does the row need the card.
  const phoneTitle = (row: StatementRow) => {
    const shared = rows.some((other) => other.key !== row.key && period(other) === period(row));
    return `${formatInvoiceMonth(period(row))}${shared ? ` ****${row.cardLast4}` : ''}`;
  };
  const isDeleting = pending !== null && deletingKey === pending.key;
  const pagination = <Pagination {...paginationProps} ariaLabels={PAGINATION_LABELS} />;

  return (
    <>
      {isPhone ? (
        <HistoryList
          items={items}
          rowFor={(row) => ({
            key: row.key,
            title: phoneTitle(row),
            amount: formatVND(row.totalSpend),
            onView: () => router.push(statementDashboardHref(row)),
            onDelete: () => setPending(row),
            deleting: deletingKey === row.key,
          })}
          empty={<Box textAlign="center" color="inherit">No statements</Box>}
          header={
            <SortSelect
              columns={columns}
              kinds={SORT_KINDS}
              sortingColumn={collectionProps.sortingColumn}
              sortingDescending={collectionProps.sortingDescending}
              setSorting={actions.setSorting}
            />
          }
          footer={paginationProps.pagesCount > 1 ? <div className="history-pagination">{pagination}</div> : null}
        />
      ) : (
        <Table
          {...collectionProps}
          onSortingChange={descendingFirst(collectionProps.sortingColumn, actions.setSorting)}
          variant="container"
          columnDefinitions={columns}
          items={items}
          trackBy="key"
          pagination={pagination}
        />
      )}
      {pending ? (
      <Modal
        visible
        onDismiss={() => {
          if (!isDeleting) setPending(null);
        }}
        header="Delete this statement?"
        closeAriaLabel="Close"
        footer={
          <Box float="right">
            <SpaceBetween direction="horizontal" size="xs">
              <Button variant="link" disabled={isDeleting} onClick={() => setPending(null)}>
                Cancel
              </Button>
              <Button variant="primary" loading={isDeleting} onClick={() => void handleDelete(pending)}>
                {isDeleting ? 'Deleting…' : 'Delete'}
              </Button>
            </SpaceBetween>
          </Box>
        }
      >
        This permanently deletes the {period(pending)} statement for ****{pending.cardLast4}. The previous S3
        version is retained for 90 days.
      </Modal>
      ) : null}
    </>
  );
}
