import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Badge, Box, Button, ButtonGroup, CloseButton, Dialog, Field, Heading, HStack, Input, Link, Portal, Spinner, Stack, Table, Text } from '@chakra-ui/react';
import { TitleBar } from '@team6083/ui';

import type { ResolvedSummaryLine } from '../../../db/summary';
import type { PartMatch, ResolutionSource, ScanEventRow } from '../../api/types';
import { QueryState } from '../../components/QueryState';
import { useCreateJobMapping } from '../../hooks/useJobMappings';
import { useApplyLateDecisions, useJobSummary } from '../../hooks/useJobs';
import { usePartLookup } from '../../hooks/usePartLookup';
import { useJobContext } from './useJobContext';

/** Field limits of the job mapping create body (src/shared/schemas/console.ts). */
const SKU_MAX = 100;
const NOTE_MAX = 500;

const SOURCE_COLOR: Record<ResolutionSource, string> = {
  job_mapping: 'purple',
  global_mapping: 'blue',
  sku_ref: 'gray',
};

export default function SummaryTab() {
  const { t } = useTranslation();
  const { job, session } = useJobContext();
  const { data, isLoading, error } = useJobSummary(job.id);

  return (
    <QueryState isLoading={isLoading} error={error}>
      {data && (
        <>
          {data.frozen && (
            <Badge colorPalette="purple" alignSelf="flex-start">
              {t('console.summary.frozen')}
            </Badge>
          )}

          <Stack gap={2}>
            <TitleBar
              title={t('console.summary.skuSummary')}
              level={3}
            />
            <Table.ScrollArea borderWidth="1px" rounded="md">
              <Table.Root size="sm">
                <Table.Header>
                  <Table.Row>
                    <Table.ColumnHeader>{t('console.fields.sku')}</Table.ColumnHeader>
                    <Table.ColumnHeader>{t('console.fields.name')}</Table.ColumnHeader>
                    <Table.ColumnHeader>{t('console.fields.quantity')}</Table.ColumnHeader>
                    <Table.ColumnHeader>{t('console.summary.barcodes')}</Table.ColumnHeader>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {data.lines
                    .filter((l) => l.lineType === 'sku')
                    .map((l) => (
                      <Table.Row key={l.lineKey}>
                        <Table.Cell>{l.sku}</Table.Cell>
                        <Table.Cell>{l.displayName}</Table.Cell>
                        <Table.Cell>{l.quantity}</Table.Cell>
                        <Table.Cell>
                          <HStack gap={2} wrap="wrap">
                            {l.barcodes.map((b) => (
                              <HStack key={b.barcode} gap={1}>
                                <Text fontSize="xs" color="fg.muted">
                                  {b.barcode}
                                </Text>
                                {b.source && (
                                  <Badge size="xs" colorPalette={SOURCE_COLOR[b.source]}>
                                    {t(`console.summary.source.${b.source}`)}
                                  </Badge>
                                )}
                              </HStack>
                            ))}
                          </HStack>
                        </Table.Cell>
                      </Table.Row>
                    ))}
                  {data.lines.filter((l) => l.lineType === 'sku').length === 0 && (
                    <Table.Row>
                      <Table.Cell colSpan={4}>
                        <Text color="fg.muted" textAlign="center" py={4}>
                          {t('console.summary.noScans')}
                        </Text>
                      </Table.Cell>
                    </Table.Row>
                  )}
                </Table.Body>
              </Table.Root>
            </Table.ScrollArea>
          </Stack>

          <Stack gap={2}>
            <TitleBar
              title={t('console.summary.unknownBarcodes')}
              level={3}
            />

            <Table.ScrollArea borderWidth="1px" rounded="md">
              <Table.Root size="sm">
                <Table.Header>
                  <Table.Row>
                    <Table.ColumnHeader>{t('console.fields.barcode')}</Table.ColumnHeader>
                    <Table.ColumnHeader>{t('console.fields.reason')}</Table.ColumnHeader>
                    <Table.ColumnHeader>{t('console.fields.quantity')}</Table.ColumnHeader>
                    <Table.ColumnHeader />
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {data.unknowns.map((l) => (
                    <UnknownRow key={l.lineKey} line={l} jobId={job.id} closed={job.status === 'closed'} isAdmin={session?.isAdmin ?? false} />
                  ))}
                  {data.unknowns.length === 0 && (
                    <Table.Row>
                      <Table.Cell colSpan={4}>
                        <Text color="fg.muted" textAlign="center" py={4}>
                          {t('console.summary.noUnknowns')}
                        </Text>
                      </Table.Cell>
                    </Table.Row>
                  )}
                </Table.Body>
              </Table.Root>
            </Table.ScrollArea>
          </Stack>

          <LateEventsPanel jobId={job.id} events={data.lateEvents} />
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
            </Stack>
            <Button size="xs" onClick={() => onUse(m)}>
              {t('console.summary.partLookup.use')}
            </Button>
          </HStack>
        ))}
    </Stack>
  );
}

function UnknownRow({ line, jobId, closed, isAdmin }: { line: ResolvedSummaryLine; jobId: string; closed: boolean; isAdmin: boolean }) {
  const { t } = useTranslation();
  const { session } = useJobContext();
  const [open, setOpen] = useState(false);
  const barcode = line.barcodes[0]?.barcode ?? '';
  const [sku, setSku] = useState('');
  const [note, setNote] = useState('');
  const [reason, setReason] = useState('');
  const [alsoGlobal, setAlsoGlobal] = useState(false);
  const createMapping = useCreateJobMapping(jobId);
  // Closed jobs are final: changing their mappings is an admin correction and needs a reason.
  const canMap = !closed || isAdmin;

  return (
    <Table.Row>
      <Table.Cell>{barcode}</Table.Cell>
      <Table.Cell>
        <Badge colorPalette="orange">{line.unknownReason ? t(`console.summary.unknownReason.${line.unknownReason}`) : null}</Badge>
      </Table.Cell>
      <Table.Cell>{line.quantity}</Table.Cell>
      <Table.Cell textAlign="right">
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
      </Table.Cell>
    </Table.Row>
  );
}

function LateEventsPanel({ jobId, events }: { jobId: string; events: ScanEventRow[] }) {
  const { t } = useTranslation();
  const applyDecisions = useApplyLateDecisions(jobId);

  if (events.length === 0) return null;

  return (
    <Box>
      <HStack justify="space-between" mb={3}>
        <Heading size="sm">{t('console.summary.late.title', { count: events.length })}</Heading>
        <ButtonGroup size="xs">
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
        </ButtonGroup>
      </HStack>
      <Table.ScrollArea borderWidth="1px" rounded="md">
        <Table.Root size="sm">
          <Table.Header>
            <Table.Row>
              <Table.ColumnHeader>{t('console.fields.barcode')}</Table.ColumnHeader>
              <Table.ColumnHeader>{t('console.fields.kind')}</Table.ColumnHeader>
              <Table.ColumnHeader>{t('console.fields.scanner')}</Table.ColumnHeader>
              <Table.ColumnHeader>{t('console.summary.late.received')}</Table.ColumnHeader>
              <Table.ColumnHeader />
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {events.map((e) => (
              <Table.Row key={e.id}>
                <Table.Cell>{e.barcode_raw}</Table.Cell>
                <Table.Cell>{t(`console.events.kind.${e.kind}`)}</Table.Cell>
                <Table.Cell>{e.scanner_name ?? '—'}</Table.Cell>
                <Table.Cell>{new Date(e.server_received_at).toLocaleString()}</Table.Cell>
                <Table.Cell textAlign="right">
                  <ButtonGroup size="xs">
                    <Button
                      colorPalette="green"
                      variant="ghost"
                      onClick={() => applyDecisions.mutate({ eventIds: [e.id], decision: 'accepted' })}
                    >
                      {t('console.summary.late.accept')}
                    </Button>
                    <Button
                      colorPalette="red"
                      variant="ghost"
                      onClick={() => applyDecisions.mutate({ eventIds: [e.id], decision: 'rejected' })}
                    >
                      {t('console.summary.late.reject')}
                    </Button>
                  </ButtonGroup>
                </Table.Cell>
              </Table.Row>
            ))}
          </Table.Body>
        </Table.Root>
      </Table.ScrollArea>
    </Box>
  );
}
