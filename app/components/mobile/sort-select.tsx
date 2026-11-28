import Select, { type SelectProps } from '@cloudscape-design/components/select';
import type { TableProps } from '@cloudscape-design/components/table';

type Props<T> = {
  columns: readonly TableProps.ColumnDefinition<T>[];
  sortingColumn?: TableProps.SortingColumn<T>;
  sortingDescending?: boolean;
  setSorting: (state: TableProps.SortingState<T>) => void;
};

const TIME = /date|time|period|month|year/i;
const TEXT = /label|name|description|category|bank|merchant|service/i;

function fieldOf(col: { sortingField?: string; id?: string }): string {
  return col.sortingField ?? col.id ?? '';
}

function words(field: string, header: string): [desc: string, asc: string] {
  if (TIME.test(field) || TIME.test(header)) return ['Newest', 'Oldest'];
  if (TEXT.test(field) || TEXT.test(header)) return ['Z to A', 'A to Z'];
  return ['Highest', 'Lowest'];
}

/**
 * Phone replacement for clickable column headers: one option per sortable
 * column and direction, e.g. "Date: Newest", "Amount: Lowest". Descending
 * comes first, matching the tables' descending-first behaviour.
 */
export function SortSelect<T>({ columns, sortingColumn, sortingDescending, setSorting }: Props<T>) {
  const sortable = columns.filter((c) => c.sortingField || c.sortingComparator);
  const options: SelectProps.Option[] = sortable.flatMap((c) => {
    const field = fieldOf(c);
    const header = typeof c.header === 'string' ? c.header : field;
    const [desc, asc] = words(field, header);
    return [
      { value: `${field}:desc`, label: `${header}: ${desc}` },
      { value: `${field}:asc`, label: `${header}: ${asc}` },
    ];
  });
  const current = sortingColumn ? `${fieldOf(sortingColumn)}:${sortingDescending ? 'desc' : 'asc'}` : null;
  const selectedOption = options.find((o) => o.value === current) ?? null;

  return (
    <Select
      ariaLabel="Sort by"
      selectedOption={selectedOption}
      options={options}
      onChange={({ detail }) => {
        const [field, dir] = (detail.selectedOption.value ?? '').split(':');
        const column = sortable.find((c) => fieldOf(c) === field);
        if (column) setSorting({ sortingColumn: column, isDescending: dir === 'desc' });
      }}
    />
  );
}
