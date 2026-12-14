import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Badge, Box, Button, Clipboard, Field, HStack, IconButton, Input, NativeSelect, Text } from '@chakra-ui/react';
import { DataTable, EmptyState, FilterBar, type DataColumn } from '@team6083/ui';
import { LuCheck, LuCopy, LuHistory } from 'react-icons/lu';

import type { EventsPageResponse } from '../../api/types';

import type { EventFilters } from '../../api/jobs';
import { QueryState } from '../../components/QueryState';
import { useJobEventsInfinite } from '../../hooks/useJobs';
import { RuleBadge, WarningBadges } from './BarcodeContributions';
import { useJobContext } from './useJobContext';

type EventRow = EventsPageResponse['events'][number];

export default function EventsTab() {
  const { t } = useTranslation();
  const { job } = useJobContext();
  const [filters, setFilters] = useState<Omit<EventFilters, 'cursor' | 'limit'>>({});
  const { data, isLoading, error, fetchNextPage, hasNextPage, isFetchingNextPage, isPlaceholderData } = useJobEventsInfinite(job.id, filters);

  const events = useMemo(() => data?.pages.flatMap((p) => p.events) ?? [], [data]);
  const voidedIds = useMemo(
    () => new Set(events.filter((e) => e.kind === 'void' && e.voids_event_id).map((e) => e.voids_event_id as string)),
    [events],
  );

  const baseColumns: DataColumn<EventRow>[] = [
    {
      key: 'id',
      header: t('console.events.columns.id'),
      cell: (e) => (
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
      ),
    },
    {
      key: 'received',
      header: t('console.events.columns.received'),
      cell: (e) => <Text textDecoration={voidedIds.has(e.id) ? 'line-through' : undefined}>{new Date(e.server_received_at).toLocaleString()}</Text>,
    },
    { key: 'kind', header: t('console.fields.kind'), cell: (e) => t(`console.events.kind.${e.kind}`) },
    {
      key: 'barcode',
      header: t('console.fields.barcode'),
      priority: 'primary',
      cell: (e) => <Text textDecoration={voidedIds.has(e.id) ? 'line-through' : undefined}>{e.barcode_raw}</Text>,
    },
    {
      key: 'convertedCode',
      header: t('console.events.columns.convertedCode'),
      cell: (e) => (e.convertedCode === e.barcode_norm || e.convertedCode === e.barcode_ean ? '—' : e.convertedCode === '' ? t('console.summary.noConvertedCode') : e.convertedCode),
    },
    { key: 'rule', header: t('console.events.columns.rule'), cell: (e) => (e.kind === 'void' ? '—' : <RuleBadge ruleId={e.ruleId} />) },
    { key: 'qty', header: t('console.events.columns.qty'), numeric: true, cell: (e) => e.quantity ?? '—' },
    { key: 'multiplier', header: t('console.events.columns.multiplier'), numeric: true, cell: (e) => (e.kind === 'void' ? '—' : `×${e.multiplier}`) },
    { key: 'effectiveQty', header: t('console.events.columns.effectiveQty'), numeric: true, cell: (e) => e.effectiveQuantity ?? '—' },
    { key: 'warnings', header: t('console.events.columns.warnings'), cell: (e) => <WarningBadges warnings={e.warnings} /> },
    ...(job.locationSwitching
      ? [{ key: 'location', header: t('console.events.columns.location'), cell: (e: EventRow) => e.location ?? '—' }]
      : []),
    {
      key: 'device',
      header: t('console.events.columns.device'),
      priority: 'secondary',
      cell: (e) => <Text fontSize="xs" color="fg.muted">{e.device_id ?? e.actor_name ?? '—'}</Text>,
    },
    { key: 'scanner', header: t('console.fields.scanner'), cell: (e) => e.scanner_name ?? '—' },
    {
      key: 'late',
      header: t('console.events.columns.late'),
      cell: (e) =>
        e.late === 1 ? (
          <Badge colorPalette={e.late_decision === 'rejected' ? 'red' : e.late_decision === 'accepted' ? 'green' : 'orange'}>
            {t(`console.events.lateDecision.${e.late_decision ?? 'pending'}`)}
          </Badge>
        ) : null,
    },
  ];

  // DataTable has no row-level props, so dim a voided row by dimming each of its cells.
  const columns = baseColumns.map((col) => ({
    ...col,
    cell: (e: EventRow) => {
      const content = col.cell(e);
      const empty = content === null || content === undefined || content === false || content === '';
      return voidedIds.has(e.id) && !empty ? <Box opacity={0.6}>{content}</Box> : content;
    },
  }));

  return (
    <>
      <FilterBar
        mb={4}
        search={{
          value: filters.barcode ?? '',
          onChange: (v) => setFilters((f) => ({ ...f, barcode: v || undefined })),
          placeholder: t('console.events.filterBarcode'),
        }}
        activeCount={[filters.scannerName, filters.kind, filters.late].filter((v) => v !== undefined).length}
        onClear={() => setFilters((f) => ({ barcode: f.barcode }))}
      >
        <Field.Root>
          <Field.Label>{t('console.fields.scanner')}</Field.Label>
          <Input
            size="sm"
            value={filters.scannerName ?? ''}
            onChange={(e) => setFilters((f) => ({ ...f, scannerName: e.target.value || undefined }))}
          />
        </Field.Root>
        <Field.Root>
          <Field.Label>{t('console.fields.kind')}</Field.Label>
          <NativeSelect.Root size="sm">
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
        </Field.Root>
        <Field.Root>
          <Field.Label>{t('console.events.columns.late')}</Field.Label>
          <NativeSelect.Root size="sm">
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
        </Field.Root>
      </FilterBar>

      <QueryState isLoading={isLoading} error={error} hasData={data !== undefined}>
        {/* Dim the previous filter's rows while the new filter loads (keepPreviousData). */}
        <Box opacity={isPlaceholderData ? 0.5 : 1} transition="opacity 0.15s" aria-busy={isPlaceholderData}>
          <DataTable
            rows={events}
            columns={columns}
            getRowId={(e) => e.id}
            empty={<EmptyState title={t('console.events.empty')} icon={<LuHistory />} />}
          />
        </Box>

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
