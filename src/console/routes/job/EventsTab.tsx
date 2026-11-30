import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Badge, Button, Clipboard, HStack, IconButton, Input, NativeSelect, Table, Text } from '@chakra-ui/react';
import { LuCheck, LuCopy } from 'react-icons/lu';

import type { EventFilters } from '../../api/jobs';
import { QueryState } from '../../components/QueryState';
import { useJobEventsInfinite } from '../../hooks/useJobs';
import { useJobContext } from './useJobContext';

export default function EventsTab() {
  const { t } = useTranslation();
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
          placeholder={t('console.events.filterBarcode')}
          onChange={(e) => setFilters((f) => ({ ...f, barcode: e.target.value || undefined }))}
        />
        <Input
          size="sm"
          maxW="xs"
          placeholder={t('console.events.filterScanner')}
          onChange={(e) => setFilters((f) => ({ ...f, scannerName: e.target.value || undefined }))}
        />
        <NativeSelect.Root size="sm" width="36">
          <NativeSelect.Field
            value={filters.kind ?? ''}
            onChange={(e) => setFilters((f) => ({ ...f, kind: (e.target.value || undefined) as EventFilters['kind'] }))}
          >
            <option value="">{t('console.events.allKinds')}</option>
            <option value="scan">{t('console.events.kindOption.scan')}</option>
            <option value="void">{t('console.events.kindOption.void')}</option>
            <option value="correction">{t('console.events.kindOption.correction')}</option>
          </NativeSelect.Field>
          <NativeSelect.Indicator />
        </NativeSelect.Root>
        <NativeSelect.Root size="sm" width="32">
          <NativeSelect.Field
            value={filters.late === undefined ? '' : String(filters.late)}
            onChange={(e) => setFilters((f) => ({ ...f, late: e.target.value === '' ? undefined : e.target.value === 'true' }))}
          >
            <option value="">{t('console.events.allEvents')}</option>
            <option value="true">{t('console.events.lateOnly')}</option>
            <option value="false">{t('console.events.onTimeOnly')}</option>
          </NativeSelect.Field>
          <NativeSelect.Indicator />
        </NativeSelect.Root>
      </HStack>

      <QueryState isLoading={isLoading} error={error}>
        <Table.ScrollArea borderWidth="1px" rounded="md">
          <Table.Root size="sm">
            <Table.Header>
              <Table.Row>
                <Table.ColumnHeader>{t('console.events.columns.id')}</Table.ColumnHeader>
                <Table.ColumnHeader>{t('console.events.columns.received')}</Table.ColumnHeader>
                <Table.ColumnHeader>{t('console.fields.kind')}</Table.ColumnHeader>
                <Table.ColumnHeader>{t('console.fields.barcode')}</Table.ColumnHeader>
                <Table.ColumnHeader>{t('console.events.columns.qty')}</Table.ColumnHeader>
                <Table.ColumnHeader>{t('console.events.columns.device')}</Table.ColumnHeader>
                <Table.ColumnHeader>{t('console.fields.scanner')}</Table.ColumnHeader>
                <Table.ColumnHeader>{t('console.events.columns.late')}</Table.ColumnHeader>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {events.length === 0 && (
                <Table.Row>
                  <Table.Cell colSpan={8}>
                    <Text color="fg.muted" textAlign="center" py={6}>
                      {t('console.events.empty')}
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
                            <IconButton size="2xs" variant="ghost" aria-label={t('console.events.copyId')}>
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
                    <Table.Cell>{t(`console.events.kind.${e.kind}`)}</Table.Cell>
                    <Table.Cell textDecoration={voided ? 'line-through' : undefined}>{e.barcode_raw}</Table.Cell>
                    <Table.Cell>{e.quantity ?? '—'}</Table.Cell>
                    <Table.Cell fontSize="xs" color="fg.muted">
                      {e.device_id ?? e.actor_name ?? '—'}
                    </Table.Cell>
                    <Table.Cell>{e.scanner_name ?? '—'}</Table.Cell>
                    <Table.Cell>
                      {e.late === 1 && <Badge colorPalette={e.late_decision === 'rejected' ? 'red' : e.late_decision === 'accepted' ? 'green' : 'orange'}>{t(`console.events.lateDecision.${e.late_decision ?? 'pending'}`)}</Badge>}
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
              {t('console.events.loadMore')}
            </Button>
          </HStack>
        )}
      </QueryState>
    </>
  );
}
