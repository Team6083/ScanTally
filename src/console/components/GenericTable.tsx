import type { ReactNode } from 'react';
import { useMemo, useState } from 'react';

import { DataTable, EmptyState, type DataColumn, type DataTableProps, type SortDirection } from '@team6083/ui';

export interface Column<T> {
  dataKey: string;
  header: ReactNode;
  sortable?: boolean;
  render: (row: T) => ReactNode;
}

export interface GenericTableProps<T> {
  items: T[];
  columns: Column<T>[];
  keyFn: (item: T) => string;
  sortingFn?: (a: T, b: T, sortBy: [string, 1 | -1]) => number;
  defaultSortBy?: [string, 1 | -1];
  emptyMessage?: string;
  onRowClick?: (row: T) => void;
  selection?: DataTableProps<T>['selection'];
  rowActions?: DataTableProps<T>['rowActions'];
}

export default function GenericTable<T>(props: GenericTableProps<T>) {
  const { items, columns, sortingFn, keyFn, defaultSortBy, emptyMessage, onRowClick, rowActions, selection } = props;

  const [sortBy, setSortBy] = useState<{ key: string, direction: SortDirection } | null>(defaultSortBy ? {
    key: defaultSortBy[0],
    direction: defaultSortBy[1] === 1 ? 'asc' : 'desc',
  } : null);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);

  const rows = useMemo(() => items.map((item) => ({ ...item, id: keyFn(item) })), [items, keyFn]);
  const columnsWithRender = useMemo(() => columns.map((col): DataColumn<T> => ({
    key: col.dataKey,
    header: col.header,
    sortValue: col.sortable ? ((row) => sortingFn?.(row, row, [col.dataKey, 1]) ?? 0) : undefined,
    cell: col.render,
  })), [columns, sortingFn]);

  return (<DataTable
    rows={rows}
    columns={columnsWithRender}
    getRowId={(item) => item.id}
    sort={{ by: sortBy, onChange: setSortBy }}
    pagination={{ page, pageSize, onPageChange: setPage, onPageSizeChange: setPageSize, pageSizes: [10, 25, 50] }}
    selection={selection}
    rowActions={rowActions}
    empty={<EmptyState title={emptyMessage} />}
  />);
}
