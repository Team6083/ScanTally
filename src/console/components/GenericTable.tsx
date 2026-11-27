import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Box, ButtonGroup, HStack, IconButton, Pagination, Table, Text, usePaginationContext } from '@chakra-ui/react';
import { LuArrowDown, LuArrowUp, LuChevronLeft, LuChevronRight } from 'react-icons/lu';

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
  topRightElement?: ReactNode;
  emptyMessage?: string;
  onRowClick?: (row: T) => void;
}

export default function GenericTable<T>(props: GenericTableProps<T>) {
  const { items, columns, sortingFn, keyFn, defaultSortBy, topRightElement, emptyMessage, onRowClick } = props;
  const [sortBy, setSortBy] = useState<[string, 1 | -1] | null>(defaultSortBy ?? null);

  return (
    <Pagination.Root count={items.length} pageSize={25} defaultPage={1}>
      <TableBody
        items={items}
        columns={columns}
        keyFn={keyFn}
        sortingFn={sortingFn}
        sortBy={sortBy}
        setSortBy={setSortBy}
        topRightElement={topRightElement}
        emptyMessage={emptyMessage}
        onRowClick={onRowClick}
      />
    </Pagination.Root>
  );
}

function TableBody<T>(props: {
  items: T[];
  columns: Column<T>[];
  keyFn: (item: T) => string;
  sortingFn?: (a: T, b: T, sortBy: [string, 1 | -1]) => number;
  sortBy: [string, 1 | -1] | null;
  setSortBy: (v: [string, 1 | -1] | null) => void;
  topRightElement?: ReactNode;
  emptyMessage?: string;
  onRowClick?: (row: T) => void;
}) {
  const { items, columns, keyFn, sortingFn, sortBy, setSortBy, topRightElement, emptyMessage, onRowClick } = props;
  const { t } = useTranslation();
  const { pageRange } = usePaginationContext();

  const pageItems = useMemo(
    () =>
      items
        .slice()
        .sort((a, b) => (sortBy && sortingFn ? sortingFn(a, b, sortBy) : 0))
        .slice(pageRange.start, pageRange.end),
    [items, pageRange.start, pageRange.end, sortBy, sortingFn],
  );

  return (
    <Box>
      {topRightElement && (
        <HStack justify="flex-end" mb={3}>
          {topRightElement}
        </HStack>
      )}

      <Table.ScrollArea borderWidth="1px" rounded="md">
        <Table.Root size="sm">
          <Table.Header>
            <Table.Row>
              {columns.map((col) => (
                <Table.ColumnHeader
                  key={col.dataKey}
                  onClick={col.sortable ? () => setSortBy(sortBy?.[1] === 1 && sortBy[0] === col.dataKey ? [col.dataKey, -1] : [col.dataKey, 1]) : undefined}
                  cursor={col.sortable ? 'pointer' : undefined}
                  userSelect="none"
                >
                  <HStack gap={1}>
                    {col.header}
                    {col.sortable && sortBy?.[0] === col.dataKey && (sortBy[1] === 1 ? <LuArrowUp /> : <LuArrowDown />)}
                  </HStack>
                </Table.ColumnHeader>
              ))}
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {pageItems.length === 0 ? (
              <Table.Row>
                <Table.Cell colSpan={columns.length}>
                  <Text color="fg.muted" textAlign="center" py={6}>
                    {emptyMessage ?? t('console.table.noData')}
                  </Text>
                </Table.Cell>
              </Table.Row>
            ) : (
              pageItems.map((row) => (
                <Table.Row
                  key={keyFn(row)}
                  onClick={onRowClick ? () => onRowClick(row) : undefined}
                  cursor={onRowClick ? 'pointer' : undefined}
                  _hover={onRowClick ? { bg: 'bg.muted' } : undefined}
                >
                  {columns.map((col) => (
                    <Table.Cell key={col.dataKey}>{col.render(row)}</Table.Cell>
                  ))}
                </Table.Row>
              ))
            )}
          </Table.Body>
        </Table.Root>
      </Table.ScrollArea>

      <HStack justify="space-between" mt={3} flexWrap="wrap">
        <Text fontSize="sm" color="fg.muted">
          {items.length === 0
            ? t('console.table.noEntries')
            : t('console.table.showing', { from: pageRange.start + 1, to: Math.min(pageRange.end, items.length), total: items.length })}
        </Text>
        <ButtonGroup variant="ghost" size="sm">
          <Pagination.PrevTrigger asChild>
            <IconButton aria-label={t('console.table.previousPage')}>
              <LuChevronLeft />
            </IconButton>
          </Pagination.PrevTrigger>
          <Pagination.Items
            render={(page) => (
              <IconButton aria-label={t('console.table.page', { page: page.value })} variant={{ base: 'ghost', _selected: 'outline' }}>
                {page.value}
              </IconButton>
            )}
          />
          <Pagination.NextTrigger asChild>
            <IconButton aria-label={t('console.table.nextPage')}>
              <LuChevronRight />
            </IconButton>
          </Pagination.NextTrigger>
        </ButtonGroup>
      </HStack>
    </Box>
  );
}
