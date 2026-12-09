import Select, { type SelectProps } from '@cloudscape-design/components/select';
import type { TableProps } from '@cloudscape-design/components/table';

type Props<T> = {
  columns: readonly TableProps.ColumnDefinition<T>[];
  /** Declared per sorting field; anything undeclared reads as a number. */
  kinds?: Readonly<Record<string, SortKind>>;
  sortingColumn?: TableProps.SortingColumn<T>;
  sortingDescending?: boolean;
  setSorting: (state: TableProps.SortingState<T>) => void;
};

/** How a column's directions read: time = Newest/Oldest, text = Z to A/A to Z, number (default) = Highest/Lowest. */
export type SortKind = 'time' | 'text' | 'number';

function fieldOf(col: { sortingField?: string; id?: string }): string {
  return col.sortingField ?? col.id ?? '';
}

const WORDS: Record<SortKind, [desc: string, asc: string]> = {
  time: ['Newest', 'Oldest'],
  text: ['Z to A', 'A to Z'],
  number: ['Highest', 'Lowest'],
};

/**
 * Phone replacement for clickable column headers: one option per sortable
 * column and direction, e.g. "Date: Newest", "Amount: Lowest". Descending
 * comes first, matching the tables' descending-first behaviour.
 */
export function SortSelect<T>({ columns, kinds, sortingColumn, sortingDescending, setSorting }: Props<T>) {
  const sortable = columns.filter((c) => c.sortingField || c.sortingComparator);
  const options: SelectProps.Option[] = sortable.flatMap((c) => {
    const field = fieldOf(c);
    const header = typeof c.header === 'string' ? c.header : field;
    const [desc, asc] = WORDS[kinds?.[field] ?? 'number'];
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
