import { useState } from 'react';
import {
  Badge,
  Box,
  Button,
  ButtonGroup,
  CloseButton,
  Dialog,
  Field,
  Heading,
  HStack,
  Input,
  Portal,
  Stack,
  Table,
  Text,
} from '@chakra-ui/react';
import { QueryState } from '../../components/QueryState';
import { useJobContext } from './useJobContext';
import { useApplyLateDecisions, useJobSummary } from '../../hooks/useJobs';
import { useCreateJobMapping } from '../../hooks/useJobMappings';
import type { ResolvedSummaryLine } from '../../../db/summary';
import type { ResolutionSource, ScanEventRow } from '../../api/types';

const SOURCE_LABEL: Record<ResolutionSource, string> = {
  job_mapping: 'Job mapping',
  global_mapping: 'Global mapping',
  sku_ref: 'SKU list',
};
const SOURCE_COLOR: Record<ResolutionSource, string> = {
  job_mapping: 'purple',
  global_mapping: 'blue',
  sku_ref: 'gray',
};

export default function SummaryTab() {
  const { job, session } = useJobContext();
  const { data, isLoading, error } = useJobSummary(job.id);

  return (
    <QueryState isLoading={isLoading} error={error}>
      {data && (
        <Stack gap={8}>
          {data.frozen && (
            <Badge colorPalette="purple" alignSelf="flex-start">
              Frozen result (job closed)
            </Badge>
          )}

          <Box>
            <Heading size="sm" mb={3}>
              SKU summary
            </Heading>
            <Table.ScrollArea borderWidth="1px" rounded="md">
              <Table.Root size="sm">
                <Table.Header>
                  <Table.Row>
                    <Table.ColumnHeader>SKU</Table.ColumnHeader>
                    <Table.ColumnHeader>Name</Table.ColumnHeader>
                    <Table.ColumnHeader>Quantity</Table.ColumnHeader>
                    <Table.ColumnHeader>Barcodes</Table.ColumnHeader>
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
                                    {SOURCE_LABEL[b.source]}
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
                          No scans yet
                        </Text>
                      </Table.Cell>
                    </Table.Row>
                  )}
                </Table.Body>
              </Table.Root>
            </Table.ScrollArea>
          </Box>

          <Box>
            <Heading size="sm" mb={3}>
              Unknown barcodes
            </Heading>
            <Table.ScrollArea borderWidth="1px" rounded="md">
              <Table.Root size="sm">
                <Table.Header>
                  <Table.Row>
                    <Table.ColumnHeader>Barcode</Table.ColumnHeader>
                    <Table.ColumnHeader>Reason</Table.ColumnHeader>
                    <Table.ColumnHeader>Quantity</Table.ColumnHeader>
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
                          No unknown barcodes
                        </Text>
                      </Table.Cell>
                    </Table.Row>
                  )}
                </Table.Body>
              </Table.Root>
            </Table.ScrollArea>
          </Box>

          <LateEventsPanel jobId={job.id} events={data.lateEvents} />
        </Stack>
      )}
    </QueryState>
  );
}

function UnknownRow({ line, jobId, closed, isAdmin }: { line: ResolvedSummaryLine; jobId: string; closed: boolean; isAdmin: boolean }) {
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
        <Badge colorPalette="orange">{line.unknownReason}</Badge>
      </Table.Cell>
      <Table.Cell>{line.quantity}</Table.Cell>
      <Table.Cell textAlign="right">
        {canMap && (
          <Button size="xs" variant="outline" onClick={() => setOpen(true)}>
            Map this barcode
          </Button>
        )}

        <Dialog.Root open={open} onOpenChange={(d) => setOpen(d.open)}>
          <Portal>
            <Dialog.Backdrop />
            <Dialog.Positioner>
              <Dialog.Content>
                <Dialog.Header>
                  <Dialog.Title>Map barcode for this job</Dialog.Title>
                </Dialog.Header>
                <Dialog.Body>
                  <Stack gap={3}>
                    <Field.Root>
                      <Field.Label>Barcode</Field.Label>
                      <Input value={barcode} disabled />
                    </Field.Root>
                    <Field.Root required>
                      <Field.Label>
                        SKU <Field.RequiredIndicator />
                      </Field.Label>
                      <Input value={sku} onChange={(e) => setSku(e.target.value)} />
                    </Field.Root>
                    <Field.Root>
                      <Field.Label>Note</Field.Label>
                      <Input value={note} onChange={(e) => setNote(e.target.value)} />
                    </Field.Root>
                    <Text fontSize="xs" color="fg.muted">
                      Creates a job mapping that applies only to this job.
                    </Text>
                    {isAdmin && (
                      <label>
                        <HStack gap={2}>
                          <input type="checkbox" checked={alsoGlobal} onChange={(e) => setAlsoGlobal(e.target.checked)} />
                          <Text fontSize="sm">Also add to global mappings</Text>
                        </HStack>
                      </label>
                    )}
                    {closed && (
                      <Field.Root required>
                        <Field.Label>
                          Reason <Field.RequiredIndicator />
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
                      Cancel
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
                      Save mapping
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
  const applyDecisions = useApplyLateDecisions(jobId);

  if (events.length === 0) return null;

  return (
    <Box>
      <HStack justify="space-between" mb={3}>
        <Heading size="sm">Late events ({events.length})</Heading>
        <ButtonGroup size="xs">
          <Button
            colorPalette="green"
            loading={applyDecisions.isPending}
            onClick={() => applyDecisions.mutate({ eventIds: events.map((e) => e.id), decision: 'accepted' })}
          >
            Accept all
          </Button>
          <Button
            colorPalette="red"
            variant="outline"
            loading={applyDecisions.isPending}
            onClick={() => applyDecisions.mutate({ eventIds: events.map((e) => e.id), decision: 'rejected' })}
          >
            Reject all
          </Button>
        </ButtonGroup>
      </HStack>
      <Table.ScrollArea borderWidth="1px" rounded="md">
        <Table.Root size="sm">
          <Table.Header>
            <Table.Row>
              <Table.ColumnHeader>Barcode</Table.ColumnHeader>
              <Table.ColumnHeader>Kind</Table.ColumnHeader>
              <Table.ColumnHeader>Scanner</Table.ColumnHeader>
              <Table.ColumnHeader>Received</Table.ColumnHeader>
              <Table.ColumnHeader />
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {events.map((e) => (
              <Table.Row key={e.id}>
                <Table.Cell>{e.barcode_raw}</Table.Cell>
                <Table.Cell>{e.kind}</Table.Cell>
                <Table.Cell>{e.scanner_name ?? '—'}</Table.Cell>
                <Table.Cell>{new Date(e.server_received_at).toLocaleString()}</Table.Cell>
                <Table.Cell textAlign="right">
                  <ButtonGroup size="xs">
                    <Button
                      colorPalette="green"
                      variant="ghost"
                      onClick={() => applyDecisions.mutate({ eventIds: [e.id], decision: 'accepted' })}
                    >
                      Accept
                    </Button>
                    <Button
                      colorPalette="red"
                      variant="ghost"
                      onClick={() => applyDecisions.mutate({ eventIds: [e.id], decision: 'rejected' })}
                    >
                      Reject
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
