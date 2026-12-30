import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import SpaceBetween from '@cloudscape-design/components/space-between';
import { colorBorderDividerDefault } from '@cloudscape-design/design-tokens';
import type { ReactNode } from 'react';

export type HistoryRow = {
  key: string;
  /** The month; also names the buttons ("View December 2026"). */
  title: string;
  badge?: ReactNode;
  amount: string;
  onView: () => void;
  onDelete: () => void;
  deleting?: boolean;
};

/**
 * Phone list of uploaded months (statements, invoices): month and total on the
 * left, View and Delete on the right. Sizes live in globals.css (.history-*).
 */
export function HistoryList<T>({ items, rowFor, empty, header, footer }: {
  items: readonly T[];
  rowFor: (item: T) => HistoryRow;
  empty: ReactNode;
  header?: ReactNode;
  /** Pagination. */
  footer?: ReactNode;
}) {
  return (
    <SpaceBetween size="s">
      {header}
      {items.length === 0 ? (
        empty
      ) : (
        <ul className="history-list">
          {items.map(rowFor).map((row) => (
            <li key={row.key} className="history-row" style={{ borderColor: colorBorderDividerDefault }}>
              <div className="history-row__text">
                <div className="history-row__title">
                  <Box fontSize="heading-s" fontWeight="bold">{row.title}</Box>
                  {row.badge}
                </div>
                <Box fontSize="heading-m" fontWeight="bold">
                  <span className="kpi-amount">{row.amount}</span>
                </Box>
              </div>
              <div className="history-row__actions">
                <Button iconName="search" ariaLabel={`View ${row.title}`} onClick={row.onView} />
                <Button
                  iconName="remove"
                  ariaLabel={`Delete ${row.title}`}
                  disabled={row.deleting}
                  onClick={row.onDelete}
                />
              </div>
            </li>
          ))}
        </ul>
      )}
      {footer}
    </SpaceBetween>
  );
}
