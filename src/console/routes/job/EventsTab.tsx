import { useMemo, useState } from 'react';
import { Badge, Button, Clipboard, HStack, IconButton, Input, NativeSelect, Table, Text } from '@chakra-ui/react';
import { LuCheck, LuCopy } from 'react-icons/lu';
import { QueryState } from '../../components/QueryState';
import { useJobContext } from './useJobContext';
import { useJobEventsInfinite } from '../../hooks/useJobs';
import type { EventFilters } from '../../api/jobs';

export default function EventsTab() {
  const { job } = useJobContext();
  const [filters, setFilters] = useState<Omit<EventFilters, 'cursor' | 'limit'>>({});
  const { data, isLoading, error, fetchNextPage, hasNextPage, isFetchingNextPage } = useJobEventsInfinite(job.id, filters);

  const events = useMemo(() => data?.pages.flatMap((p) => p.events) ?? [], [data]);
  const voidedIds = useMemo(
    () => new Set(events.filter((e) => e.kind === 'void' && e.voids_event_id).map((e) => e.voids_event_id as string)),
    [events],
  );

  return (
    <>
      <HStack mb={4} gap={3} flexWrap="wrap">
        <Input
          size="sm"
          maxW="xs"
          placeholder="Filter by barcode"
          onChange={(e) => setFilters((f) => ({ ...f, barcode: e.target.value || undefined }))}
        />
        <Input
          size="sm"
          maxW="xs"
          placeholder="Filter by scanner name"
          onChange={(e) => setFilters((f) => ({ ...f, scannerName: e.target.value || undefined }))}
        />
        <NativeSelect.Root size="sm" width="36">
          <NativeSelect.Field
            value={filters.kind ?? ''}
            onChange={(e) => setFilters((f) => ({ ...f, kind: (e.target.value || undefined) as EventFilters['kind'] }))}
          >
            <option value="">All kinds</option>
            <option value="scan">Scan</option>
            <option value="void">Void</option>
            <option value="correction">Correction</option>
          </NativeSelect.Field>
          <NativeSelect.Indicator />
        </NativeSelect.Root>
        <NativeSelect.Root size="sm" width="32">
          <NativeSelect.Field
            value={filters.late === undefined ? '' : String(filters.late)}
            onChange={(e) => setFilters((f) => ({ ...f, late: e.target.value === '' ? undefined : e.target.value === 'true' }))}
          >
            <option value="">All events</option>
            <option value="true">Late only</option>
            <option value="false">On-time only</option>
          </NativeSelect.Field>
          <NativeSelect.Indicator />
        </NativeSelect.Root>
      </HStack>

      <QueryState isLoading={isLoading} error={error}>
        <Table.ScrollArea borderWidth="1px" rounded="md">
          <Table.Root size="sm">
            <Table.Header>
              <Table.Row>
                <Table.ColumnHeader>ID</Table.ColumnHeader>
                <Table.ColumnHeader>Received</Table.ColumnHeader>
                <Table.ColumnHeader>Kind</Table.ColumnHeader>
                <Table.ColumnHeader>Barcode</Table.ColumnHeader>
                <Table.ColumnHeader>Qty</Table.ColumnHeader>
                <Table.ColumnHeader>Device</Table.ColumnHeader>
                <Table.ColumnHeader>Scanner</Table.ColumnHeader>
                <Table.ColumnHeader>Late</Table.ColumnHeader>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {events.length === 0 && (
                <Table.Row>
                  <Table.Cell colSpan={8}>
                    <Text color="fg.muted" textAlign="center" py={6}>
                      No events match these filters.
                    </Text>
                  </Table.Cell>
                </Table.Row>
              )}
              {events.map((e) => {
                const voided = voidedIds.has(e.id);
                return (
                  <Table.Row key={e.id} opacity={voided ? 0.6 : 1}>
                    <Table.Cell>
                      <Clipboard.Root value={e.id}>
                        <HStack gap={1}>
                          <Text fontFamily="mono" fontSize="xs">
                            {e.id.slice(0, 8)}
                          </Text>
                          <Clipboard.Trigger asChild>
                            <IconButton size="2xs" variant="ghost" aria-label="Copy event ID">
                              <Clipboard.Indicator copied={<LuCheck />}>
                                <LuCopy />
                              </Clipboard.Indicator>
                            </IconButton>
                          </Clipboard.Trigger>
                        </HStack>
                      </Clipboard.Root>
                    </Table.Cell>
                    <Table.Cell textDecoration={voided ? 'line-through' : undefined}>
                      {new Date(e.server_received_at).toLocaleString()}
                    </Table.Cell>
                    <Table.Cell>{e.kind}</Table.Cell>
                    <Table.Cell textDecoration={voided ? 'line-through' : undefined}>{e.barcode_raw}</Table.Cell>
                    <Table.Cell>{e.quantity ?? '—'}</Table.Cell>
                    <Table.Cell fontSize="xs" color="fg.muted">
                      {e.device_id ?? e.actor_name ?? '—'}
                    </Table.Cell>
                    <Table.Cell>{e.scanner_name ?? '—'}</Table.Cell>
                    <Table.Cell>
                      {e.late === 1 && <Badge colorPalette={e.late_decision === 'rejected' ? 'red' : e.late_decision === 'accepted' ? 'green' : 'orange'}>{e.late_decision ?? 'pending'}</Badge>}
                    </Table.Cell>
                  </Table.Row>
                );
              })}
            </Table.Body>
          </Table.Root>
        </Table.ScrollArea>

        {hasNextPage && (
          <HStack justify="center" mt={4}>
            <Button size="sm" variant="outline" loading={isFetchingNextPage} onClick={() => void fetchNextPage()}>
              Load more
            </Button>
          </HStack>
        )}
      </QueryState>
    </>
  );
}
