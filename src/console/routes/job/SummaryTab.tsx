import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Badge, Box, Button, ButtonGroup, CloseButton, Dialog, Field, Heading, HStack, Input, Link, Portal, Spinner, Stack, Text } from '@chakra-ui/react';
import { DataTable, EmptyState, TitleBar, type DataColumn } from '@team6083/ui';

import type { ResolvedSummaryLine } from '../../../db/summary';
import type { PartMatch, ScanEventRow } from '../../api/types';
import { QueryState } from '../../components/QueryState';
import { useCreateJobMapping } from '../../hooks/useJobMappings';
import { useApplyLateDecisions, useJobSummary } from '../../hooks/useJobs';
import { usePartLookup } from '../../hooks/usePartLookup';
import { BarcodeContributions } from './BarcodeContributions';
import { useJobContext } from './useJobContext';
import { LuScanBarcode, LuScanSearch } from 'react-icons/lu';

/** Field limits of the job mapping create body (src/shared/schemas/console.ts). */
const SKU_MAX = 100;
const NOTE_MAX = 500;

/** The raw barcodes of a line (several can convert to the same code). */
const rawBarcodes = (l: ResolvedSummaryLine) => l.barcodes.map((b) => b.barcode).join(', ');

/** The code resolution ran on; the barcodes of one unknown line all share it. */
const convertedCodeOf = (l: ResolvedSummaryLine) => l.barcodes[0]?.convertedCode ?? '';

export default function SummaryTab() {
  const { t } = useTranslation();
  const { job, session } = useJobContext();
  const { data, isLoading, error } = useJobSummary(job.id);

  const locationColumns: DataColumn<ResolvedSummaryLine>[] = job.locationSwitching
    ? [{ key: 'location', header: t('console.summary.location'), cell: (l) => l.location ?? '' }]
    : [];

  // SKU resolution off: the barcode is the item, so there is no SKU, name or unknown section.
  const barcodeColumns: DataColumn<ResolvedSummaryLine>[] = [
    { key: 'barcode', header: t('console.fields.barcode'), priority: 'primary', cell: (l) => rawBarcodes(l) },
    { key: 'conversion', header: t('console.summary.conversion'), cell: (l) => <BarcodeContributions barcodes={l.barcodes} /> },
    ...locationColumns,
    { key: 'quantity', header: t('console.fields.quantity'), numeric: true, cell: (l) => l.quantity },
  ];

  const skuColumns: DataColumn<ResolvedSummaryLine>[] = [
    ...locationColumns,
    { key: 'sku', header: t('console.fields.sku'), cell: (l) => l.sku },
    {
      key: 'displayName',
      header: t('console.fields.name'),
      // Capped and wrapped, so a long name (even one without spaces) does not squeeze the other columns. The table's scroll area sets nowrap.
      cell: (l) => l.displayName && <Text as="span" display="block" maxW={{ md: 'sm' }} whiteSpace="normal" overflowWrap="anywhere">{l.displayName}</Text>,
    },
    { key: 'quantity', header: t('console.fields.quantity'), cell: (l) => l.quantity },
    {
      key: 'barcodes', header: t('console.summary.barcodes'), cell: (l) => <BarcodeContributions barcodes={l.barcodes} withRaw />,
    },
  ];

  const unknownColumns: DataColumn<ResolvedSummaryLine>[] = [
    { key: 'barcode', header: t('console.fields.barcode'), priority: 'primary', cell: (l) => rawBarcodes(l) },
    {
      key: 'convertedCode',
      header: t('console.summary.convertedCode'),
      cell: (l) => convertedCodeOf(l) || <Text as="span" color="fg.muted">{t('console.summary.noConvertedCode')}</Text>,
    },
    { key: 'conversion', header: t('console.summary.conversion'), cell: (l) => <BarcodeContributions barcodes={l.barcodes} showCode={false} /> },
    ...locationColumns,
    {
      key: 'reason',
      header: t('console.fields.reason'),
      cell: (l) => <Badge colorPalette="orange">{l.unknownReason ? t(`console.summary.unknownReason.${l.unknownReason}`) : null}</Badge>,
    },
    { key: 'quantity', header: t('console.fields.quantity'), numeric: true, cell: (l) => l.quantity },
    {
      key: 'actions',
      header: '',
      cell: (l) => <UnknownAction line={l} jobId={job.id} closed={job.status === 'closed'} isAdmin={session?.isAdmin ?? false} canEdit={job.myAccess !== 'viewer'} />,
    },
  ];

  return (
    <QueryState isLoading={isLoading} error={error}>
      {data && (
        <>
          {data.frozen && (
            <Badge colorPalette="purple" alignSelf="flex-start">
              {t('console.summary.frozen')}
            </Badge>
          )}

          {!job.skuResolution && (
            <Box>
              <TitleBar title={t('console.summary.barcodeSummary')} level={3} mb={2} />

              <DataTable
                rows={data.lines}
                columns={barcodeColumns}
                getRowId={(l) => l.lineKey}
                empty={<EmptyState title={t('console.summary.noScans')} icon={<LuScanBarcode />} />}
              />
            </Box>
          )}

          {job.skuResolution && (<>
          <Box>
            <TitleBar
              title={t('console.summary.skuSummary')}
              level={3}
              mb={2}
            />

            <DataTable
              rows={data.lines.filter((l) => l.lineType === 'sku')}
              columns={skuColumns}
              getRowId={(l) => l.lineKey}
              empty={<EmptyState title={t('console.summary.noScans')} icon={<LuScanBarcode />} />}
            />
          </Box>

          <Box>
            <TitleBar
              title={t('console.summary.unknownBarcodes')}
              level={3}
              mb={2}
            />

            <DataTable
              rows={data.unknowns}
              columns={unknownColumns}
              getRowId={(l) => l.lineKey}
              empty={<EmptyState title={t('console.summary.noUnknowns')} icon={<LuScanSearch />} />}
            />
          </Box>
          </>)}

          <LateEventsPanel jobId={job.id} events={data.lateEvents} canDecide={job.myAccess !== 'viewer' && (job.status !== 'closed' || (session?.isAdmin ?? false))} />
        </>
      )}
    </QueryState>
  );
}

function PartLookupPanel({ barcode, onUse }: { barcode: string; onUse: (match: PartMatch) => void }) {
  const { t } = useTranslation();
  const lookup = usePartLookup(barcode);

  return (
    <Stack gap={2}>
      <Button size="xs" variant="outline" alignSelf="flex-start" loading={lookup.isFetching} onClick={() => void lookup.refetch()}>
        {t('console.summary.partLookup.button')}
      </Button>
      {lookup.isFetching && (
        <HStack gap={2}>
          <Spinner size="xs" />
          <Text fontSize="xs" color="fg.muted">
            {t('console.summary.partLookup.searching')}
          </Text>
        </HStack>
      )}
      {!lookup.isFetching && lookup.error && (
        <Text fontSize="xs" color="fg.error">
          {t('console.summary.partLookup.failed', { message: (lookup.error as Error).message })}
        </Text>
      )}
      {!lookup.isFetching && !lookup.error && lookup.data?.outcome === 'not_found' && (
        <Text fontSize="xs" color="fg.muted">
          {t('console.summary.partLookup.notFound')}
        </Text>
      )}
      {!lookup.isFetching && !lookup.error && lookup.data?.outcome === 'unsupported' && (
        <Text fontSize="xs" color="fg.muted">
          {t('console.summary.partLookup.unsupported')}
        </Text>
      )}
      {!lookup.isFetching &&
        !lookup.error &&
        lookup.data?.matches.map((m, i) => (
          <HStack key={`${m.sku}-${i}`} justify="space-between" borderWidth="1px" rounded="md" p={2} gap={3}>
            <Stack gap={0} minW={0}>
              <Text fontSize="sm" fontWeight="medium">
                {m.sku}
              </Text>
              <Text fontSize="xs" color="fg.muted" truncate>
                {m.name}
              </Text>
              <HStack gap={2}>
                {m.price && <Text fontSize="xs">{t('console.summary.partLookup.price', { price: m.price })}</Text>}
                {m.inStock !== null && (
                  <Badge size="xs" colorPalette={m.inStock ? 'green' : 'red'}>
                    {m.inStock ? t('console.summary.partLookup.inStock') : t('console.summary.partLookup.outOfStock')}
                  </Badge>
                )}
                {m.url && (
                  <Link href={m.url} target="_blank" rel="noopener noreferrer" fontSize="xs">
                    {t('console.summary.partLookup.openProduct')}
                  </Link>
                )}
              </HStack>
              {m.stale && m.fetchedAt && (
                <Text fontSize="xs" color="fg.warning">
                  {t('console.summary.partLookup.stale', { time: new Date(m.fetchedAt).toLocaleString() })}
                </Text>
              )}
            </Stack>
            <Button size="xs" onClick={() => onUse(m)}>
              {t('console.summary.partLookup.use')}
            </Button>
          </HStack>
        ))}
    </Stack>
  );
}

function UnknownAction({ line, jobId, closed, isAdmin, canEdit }: { line: ResolvedSummaryLine; jobId: string; closed: boolean; isAdmin: boolean; canEdit: boolean }) {
  const { t } = useTranslation();
  const { session } = useJobContext();
  const [open, setOpen] = useState(false);
  // Mappings match converted codes, so the mapping is for the code the rules produced, not the raw scan.
  const barcode = convertedCodeOf(line);
  const [sku, setSku] = useState('');
  const [note, setNote] = useState('');
  const [reason, setReason] = useState('');
  const [alsoGlobal, setAlsoGlobal] = useState(false);
  const createMapping = useCreateJobMapping(jobId);
  // Closed jobs are final: changing their mappings is an admin correction and needs a reason.
  // A rule that left no code at all (conversion_empty) has nothing to map.
  const canMap = canEdit && (!closed || isAdmin) && barcode !== '';

  return (
    <>
      {canMap && (
        <Button size="xs" variant="outline" onClick={() => setOpen(true)}>
          {t('console.summary.mapThisBarcode')}
        </Button>
      )}

      <Dialog.Root open={open} onOpenChange={(d) => setOpen(d.open)}>
        <Portal>
          <Dialog.Backdrop />
          <Dialog.Positioner>
            <Dialog.Content>
              <Dialog.Header>
                <Dialog.Title>{t('console.summary.mapDialogTitle')}</Dialog.Title>
              </Dialog.Header>
              <Dialog.Body>
                <Stack gap={3}>
                  <Field.Root>
                    <Field.Label>{t('console.fields.barcode')}</Field.Label>
                    <Input value={barcode} disabled />
                  </Field.Root>
                  {session?.features.partLookup && barcode && (
                    <PartLookupPanel
                      barcode={barcode}
                      onUse={(m) => {
                        setSku(m.sku.slice(0, SKU_MAX));
                        if (note.trim().length === 0 && m.name) setNote(m.name.slice(0, NOTE_MAX));
                      }}
                    />
                  )}
                  <Field.Root required>
                    <Field.Label>
                      {t('console.fields.sku')} <Field.RequiredIndicator />
                    </Field.Label>
                    <Input value={sku} onChange={(e) => setSku(e.target.value)} />
                  </Field.Root>
                  <Field.Root>
                    <Field.Label>{t('console.fields.note')}</Field.Label>
                    <Input value={note} onChange={(e) => setNote(e.target.value)} />
                  </Field.Root>
                  <Text fontSize="xs" color="fg.muted">
                    {t('console.summary.mapJobOnly')}
                  </Text>
                  {isAdmin && (
                    <label>
                      <HStack gap={2}>
                        <input type="checkbox" checked={alsoGlobal} onChange={(e) => setAlsoGlobal(e.target.checked)} />
                        <Text fontSize="sm">{t('console.summary.alsoGlobal')}</Text>
                      </HStack>
                    </label>
                  )}
                  {closed && (
                    <Field.Root required>
                      <Field.Label>
                        {t('console.fields.reason')} <Field.RequiredIndicator />
                      </Field.Label>
                      <Input value={reason} onChange={(e) => setReason(e.target.value)} />
                    </Field.Root>
                  )}
                  {createMapping.error && (
                    <Field.Root invalid>
                      <Field.ErrorText>{(createMapping.error as Error).message}</Field.ErrorText>
                    </Field.Root>
                  )}
                </Stack>
              </Dialog.Body>
              <Dialog.Footer>
                <ButtonGroup size="sm">
                  <Button variant="outline" onClick={() => setOpen(false)}>
                    {t('common.cancel')}
                  </Button>
                  <Button
                    loading={createMapping.isPending}
                    disabled={sku.trim().length === 0 || (closed && reason.trim().length === 0)}
                    onClick={() =>
                      createMapping.mutate(
                        {
                          barcode,
                          sku: sku.trim(),
                          note: note.trim() || undefined,
                          alsoGlobal: isAdmin && alsoGlobal ? true : undefined,
                          reason: closed ? reason.trim() : undefined,
                        },
                        { onSuccess: () => setOpen(false) },
                      )
                    }
                  >
                    {t('console.summary.saveMapping')}
                  </Button>
                </ButtonGroup>
              </Dialog.Footer>
              <Dialog.CloseTrigger asChild>
                <CloseButton size="sm" />
              </Dialog.CloseTrigger>
            </Dialog.Content>
          </Dialog.Positioner>
        </Portal>
      </Dialog.Root>
    </>
  );
}

function LateEventsPanel({ jobId, events, canDecide }: { jobId: string; events: ScanEventRow[]; canDecide: boolean }) {
  const { t } = useTranslation();
  const applyDecisions = useApplyLateDecisions(jobId);

  if (events.length === 0) return null;

  const lateColumns: DataColumn<ScanEventRow>[] = [
    { key: 'barcode', header: t('console.fields.barcode'), priority: 'primary', cell: (e) => e.barcode_raw },
    { key: 'kind', header: t('console.fields.kind'), cell: (e) => t(`console.events.kind.${e.kind}`) },
    { key: 'scanner', header: t('console.fields.scanner'), cell: (e) => e.scanner_name ?? '—' },
    { key: 'received', header: t('console.summary.late.received'), cell: (e) => new Date(e.server_received_at).toLocaleString() },
    ...(canDecide ? [{
      key: 'actions',
      header: '',
      cell: (e: ScanEventRow) => (
        <ButtonGroup size="xs">
          <Button colorPalette="green" variant="ghost" onClick={() => applyDecisions.mutate({ eventIds: [e.id], decision: 'accepted' })}>
            {t('console.summary.late.accept')}
          </Button>
          <Button colorPalette="red" variant="ghost" onClick={() => applyDecisions.mutate({ eventIds: [e.id], decision: 'rejected' })}>
            {t('console.summary.late.reject')}
          </Button>
        </ButtonGroup>
      ),
    }] : []),
  ];

  return (
    <Box>
      <HStack justify="space-between" mb={3}>
        <Heading size="sm">{t('console.summary.late.title', { count: events.length })}</Heading>
        {canDecide && <ButtonGroup size="xs">
          <Button
            colorPalette="green"
            loading={applyDecisions.isPending}
            onClick={() => applyDecisions.mutate({ eventIds: events.map((e) => e.id), decision: 'accepted' })}
          >
            {t('console.summary.late.acceptAll')}
          </Button>
          <Button
            colorPalette="red"
            variant="outline"
            loading={applyDecisions.isPending}
            onClick={() => applyDecisions.mutate({ eventIds: events.map((e) => e.id), decision: 'rejected' })}
          >
            {t('console.summary.late.rejectAll')}
          </Button>
        </ButtonGroup>}
      </HStack>
      <DataTable
        rows={events}
        columns={lateColumns}
        getRowId={(e) => e.id}
      />
    </Box>
  );
}
