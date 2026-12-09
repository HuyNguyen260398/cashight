import Box from '@cloudscape-design/components/box';
import SpaceBetween from '@cloudscape-design/components/space-between';
import { Fragment, type ReactNode } from 'react';

export type CardContent = { key: string; title: ReactNode; amount: ReactNode; detail?: ReactNode; actions?: ReactNode };

export type CardListProps<T> = {
  items: readonly T[];
  cardFor: (item: T) => CardContent;
  /** Group header text; groups keep item order (a new header starts when the value changes). */
  groupBy?: (item: T) => string;
  empty: ReactNode;
  header?: ReactNode;
  /** Pagination. */
  footer?: ReactNode;
};

const DAY_FORMAT = new Intl.DateTimeFormat('en-GB', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
});

/** `'2026-05-28'` -> `'Thu 28 May'`, in English, independent of the viewer's timezone. */
export function formatDayHeader(isoDate: string): string {
  const parts = Object.fromEntries(
    DAY_FORMAT.formatToParts(new Date(`${isoDate}T00:00:00Z`)).map((p) => [p.type, p.value]),
  );
  return `${parts.weekday} ${parts.day} ${parts.month}`;
}

function Card({ card }: { card: CardContent }) {
  return (
    <li style={{ listStyle: 'none' }}>
      <Box padding={{ vertical: 'xs' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'baseline' }}>
          <div style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
            <Box fontWeight="bold">{card.title}</Box>
          </div>
          <div style={{ flexShrink: 0, textAlign: 'right' }}>{card.amount}</div>
        </div>
        {card.detail ? (
          <Box color="text-body-secondary" fontSize="body-s">
            {card.detail}
          </Box>
        ) : null}
        {card.actions ? <Box padding={{ top: 'xxs' }}>{card.actions}</Box> : null}
      </Box>
    </li>
  );
}

export function CardList<T>({ items, cardFor, groupBy, empty, header, footer }: CardListProps<T>) {
  const groups: { label: string | null; cards: CardContent[] }[] = [];
  for (const item of items) {
    const label = groupBy ? groupBy(item) : null;
    const last = groups[groups.length - 1];
    if (last && last.label === label) last.cards.push(cardFor(item));
    else groups.push({ label, cards: [cardFor(item)] });
  }

  return (
    <SpaceBetween size="s">
      {header}
      {items.length === 0 ? (
        empty
      ) : (
        <ul style={{ margin: 0, padding: 0 }}>
          {groups.map((g, i) => (
            <Fragment key={`${g.label ?? ''}:${i}`}>
              {g.label !== null ? (
                <li style={{ listStyle: 'none' }}>
                  <Box variant="h3" padding={{ top: i === 0 ? 'n' : 's', bottom: 'xxs' }}>
                    {g.label}
                  </Box>
                </li>
              ) : null}
              {g.cards.map((c) => (
                <Card key={c.key} card={c} />
              ))}
            </Fragment>
          ))}
        </ul>
      )}
      {footer}
    </SpaceBetween>
  );
}
