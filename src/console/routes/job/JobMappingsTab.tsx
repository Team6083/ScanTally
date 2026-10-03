import { useRef, useState } from 'react';
import {
  Badge,
  Button,
  ButtonGroup,
  CloseButton,
  Dialog,
  Field,
  HStack,
  Icon,
  Input,
  NativeSelect,
  Portal,
  Stack,
  Table,
  Text,
} from '@chakra-ui/react';
import { LuArrowUpToLine, LuDownload, LuPencil, LuPlus, LuTrash2, LuUpload } from 'react-icons/lu';
import { QueryState } from '../../components/QueryState';
import { useJobContext } from './useJobContext';
import {
  useCommitJobMappingsImport,
  useCreateJobMapping,
  useDeleteJobMapping,
  useJobMappingsList,
  usePromoteJobMappings,
  useUpdateJobMapping,
} from '../../hooks/useJobMappings';
import { exportJobMappingsCsv, importJobMappings } from '../../api/jobMappings';
import { ApiError } from '../../api/client';
import type { ConflictResolution, JobMappingDto, MappingCsvDiffRow, PromoteConflict } from '../../api/types';

export default function JobMappingsTab() {
  const { job, session } = useJobContext();
  const isAdmin = session?.isAdmin ?? false;
  const closed = job.status === 'closed';
  // Open/paused jobs: any member may edit. Closed: editing is a correction, admin only, with a reason.
  const canWrite = closed ? isAdmin : true;
  const { data, isLoading, error } = useJobMappingsList(job.id);
  const [editTarget, setEditTarget] = useState<JobMappingDto | 'new' | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<JobMappingDto | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [promoteIds, setPromoteIds] = useState<string[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const mappings = data?.mappings ?? [];

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <Stack gap={4}>
      <Text fontSize="sm" color="fg.muted">
        Job mappings apply only to this job and override the global mapping for the same barcode.
        {closed && ' This job is closed: changes are corrections and need an admin and a reason. Re-freeze afterwards to update the frozen result.'}
      </Text>

      <HStack justify="flex-end">
        <ButtonGroup size="sm">
          {isAdmin && (
            <Button variant="outline" disabled={selected.size === 0} onClick={() => setPromoteIds([...selected])}>
              <Icon>
                <LuArrowUpToLine />
              </Icon>
              Promote to global{selected.size > 0 ? ` (${selected.size})` : ''}
            </Button>
          )}
          <Button variant="outline" onClick={() => void exportJobMappingsCsv(job.id)}>
            <Icon>
              <LuDownload />
            </Icon>
            Export CSV
          </Button>
          {canWrite && (
            <>
              <Button variant="outline" onClick={() => setImportOpen(true)}>
                <Icon>
                  <LuUpload />
                </Icon>
                Import CSV
              </Button>
              <Button onClick={() => setEditTarget('new')}>
                <Icon>
                  <LuPlus />
                </Icon>
                Add mapping
              </Button>
            </>
          )}
        </ButtonGroup>
      </HStack>

      <QueryState isLoading={isLoading} error={error}>
        <Table.ScrollArea borderWidth="1px" rounded="md">
          <Table.Root size="sm">
            <Table.Header>
              <Table.Row>
                {isAdmin && <Table.ColumnHeader w="8" />}
                <Table.ColumnHeader>Barcode</Table.ColumnHeader>
                <Table.ColumnHeader>SKU</Table.ColumnHeader>
                <Table.ColumnHeader>Note</Table.ColumnHeader>
                <Table.ColumnHeader>Global mapping</Table.ColumnHeader>
                <Table.ColumnHeader />
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {mappings.map((m) => (
                <Table.Row key={m.id}>
                  {isAdmin && (
                    <Table.Cell>
                      <input
                        type="checkbox"
                        aria-label={`Select ${m.barcodeNorm}`}
                        checked={selected.has(m.id)}
                        onChange={() => toggle(m.id)}
                      />
                    </Table.Cell>
                  )}
                  <Table.Cell>{m.barcodeNorm}</Table.Cell>
                  <Table.Cell>{m.sku}</Table.Cell>
                  <Table.Cell>{m.note ?? '—'}</Table.Cell>
                  <Table.Cell>
                    <HStack gap={1} wrap="wrap">
                      {m.overridesGlobal.map((g) => (
                        <Badge key={g.id} colorPalette={g.sku === m.sku ? 'gray' : 'orange'}>
                          {g.sku === m.sku ? `same as global ${g.sku}` : `overrides ${g.sku}`}
                        </Badge>
                      ))}
                      {m.promotedAt && <Badge colorPalette="green">promoted</Badge>}
                      {m.overridesGlobal.length === 0 && !m.promotedAt && (
                        <Text color="fg.muted" fontSize="xs">
                          job only
                        </Text>
                      )}
                    </HStack>
                  </Table.Cell>
                  <Table.Cell textAlign="right">
                    {canWrite && (
                      <ButtonGroup size="xs" variant="ghost">
                        <Button onClick={() => setEditTarget(m)}>
                          <Icon>
                            <LuPencil />
                          </Icon>
                        </Button>
                        <Button colorPalette="red" onClick={() => setDeleteTarget(m)}>
                          <Icon>
                            <LuTrash2 />
                          </Icon>
                        </Button>
                      </ButtonGroup>
                    )}
                  </Table.Cell>
                </Table.Row>
              ))}
              {mappings.length === 0 && (
                <Table.Row>
                  <Table.Cell colSpan={isAdmin ? 6 : 5}>
                    <Text color="fg.muted" textAlign="center" py={4}>
                      No job mappings yet.
                    </Text>
                  </Table.Cell>
                </Table.Row>
              )}
            </Table.Body>
          </Table.Root>
        </Table.ScrollArea>
      </QueryState>

      {editTarget && (
        <JobMappingEditDialog jobId={job.id} closed={closed} target={editTarget} onClose={() => setEditTarget(null)} />
      )}
      {deleteTarget && (
        <JobMappingDeleteDialog jobId={job.id} closed={closed} target={deleteTarget} onClose={() => setDeleteTarget(null)} />
      )}
      <JobMappingsImportDialog jobId={job.id} closed={closed} open={importOpen} onOpenChange={setImportOpen} />
      {promoteIds && (
        <PromoteDialog
          jobId={job.id}
          ids={promoteIds}
          onClose={(done) => {
            setPromoteIds(null);
            if (done) setSelected(new Set());
          }}
        />
      )}
    </Stack>
  );
}

function ReasonField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <Field.Root required>
      <Field.Label>
        Reason <Field.RequiredIndicator />
      </Field.Label>
      <Input value={value} onChange={(e) => onChange(e.target.value)} placeholder="Why is this closed job being corrected?" />
    </Field.Root>
  );
}

function ErrorText({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <Field.Root invalid>
      <Field.ErrorText>{(error as Error).message}</Field.ErrorText>
    </Field.Root>
  );
}

function JobMappingEditDialog({
  jobId,
  closed,
  target,
  onClose,
}: {
  jobId: string;
  closed: boolean;
  target: JobMappingDto | 'new';
  onClose: () => void;
}) {
  const isNew = target === 'new';
  const [barcode, setBarcode] = useState(isNew ? '' : target.barcodeNorm);
  const [sku, setSku] = useState(isNew ? '' : target.sku);
  const [note, setNote] = useState(isNew ? '' : (target.note ?? ''));
  const [reason, setReason] = useState('');
  const create = useCreateJobMapping(jobId);
  const update = useUpdateJobMapping(jobId);
  const reasonOk = !closed || reason.trim().length > 0;

  return (
    <Dialog.Root open onOpenChange={(d) => !d.open && onClose()}>
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner>
          <Dialog.Content>
            <Dialog.Header>
              <Dialog.Title>{isNew ? 'Add job mapping' : 'Edit job mapping'}</Dialog.Title>
            </Dialog.Header>
            <Dialog.Body>
              <Stack gap={3}>
                <Field.Root required disabled={!isNew}>
                  <Field.Label>
                    Barcode <Field.RequiredIndicator />
                  </Field.Label>
                  <Input value={barcode} onChange={(e) => setBarcode(e.target.value)} />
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
                {closed && <ReasonField value={reason} onChange={setReason} />}
                <ErrorText error={create.error ?? update.error} />
              </Stack>
            </Dialog.Body>
            <Dialog.Footer>
              <ButtonGroup size="sm">
                <Button variant="outline" onClick={onClose}>
                  Cancel
                </Button>
                <Button
                  loading={create.isPending || update.isPending}
                  disabled={barcode.trim().length === 0 || sku.trim().length === 0 || !reasonOk}
                  onClick={() => {
                    const reasonValue = closed ? reason.trim() : undefined;
                    if (isNew) {
                      create.mutate(
                        { barcode: barcode.trim(), sku: sku.trim(), note: note.trim() || undefined, reason: reasonValue },
                        { onSuccess: onClose },
                      );
                    } else {
                      update.mutate(
                        { id: target.id, body: { sku: sku.trim(), note: note.trim() || null, reason: reasonValue } },
                        { onSuccess: onClose },
                      );
                    }
                  }}
                >
                  Save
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
  );
}

function JobMappingDeleteDialog({
  jobId,
  closed,
  target,
  onClose,
}: {
  jobId: string;
  closed: boolean;
  target: JobMappingDto;
  onClose: () => void;
}) {
  const [reason, setReason] = useState('');
  const del = useDeleteJobMapping(jobId);

  return (
    <Dialog.Root open onOpenChange={(d) => !d.open && onClose()}>
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner>
          <Dialog.Content>
            <Dialog.Header>
              <Dialog.Title>Delete job mapping?</Dialog.Title>
            </Dialog.Header>
            <Dialog.Body>
              <Stack gap={3}>
                <Text>
                  Remove the mapping for barcode "{target.barcodeNorm}" from this job. The barcode then resolves through
                  the global mappings.
                </Text>
                {closed && <ReasonField value={reason} onChange={setReason} />}
                <ErrorText error={del.error} />
              </Stack>
            </Dialog.Body>
            <Dialog.Footer>
              <ButtonGroup size="sm">
                <Button variant="outline" onClick={onClose}>
                  Cancel
                </Button>
                <Button
                  colorPalette="red"
                  loading={del.isPending}
                  disabled={closed && reason.trim().length === 0}
                  onClick={() => del.mutate({ id: target.id, reason: closed ? reason.trim() : undefined }, { onSuccess: onClose })}
                >
                  Delete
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
  );
}

function JobMappingsImportDialog({
  jobId,
  closed,
  open,
  onOpenChange,
}: {
  jobId: string;
  closed: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [csvText, setCsvText] = useState<string | null>(null);
  const [diff, setDiff] = useState<MappingCsvDiffRow[] | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const commit = useCommitJobMappingsImport(jobId);

  const reset = () => {
    setCsvText(null);
    setDiff(null);
    setPreviewError(null);
    setReason('');
    if (fileRef.current) fileRef.current.value = '';
  };

  async function handleFile(file: File) {
    const text = await file.text();
    setCsvText(text);
    setPreviewing(true);
    setPreviewError(null);
    try {
      setDiff((await importJobMappings(jobId, text, true)).diff);
    } catch (err) {
      setPreviewError(err instanceof Error ? err.message : 'Failed to preview CSV');
    } finally {
      setPreviewing(false);
    }
  }

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(d) => {
        onOpenChange(d.open);
        if (!d.open) reset();
      }}
      size="xl"
    >
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner>
          <Dialog.Content>
            <Dialog.Header>
              <Dialog.Title>Import job mappings CSV</Dialog.Title>
            </Dialog.Header>
            <Dialog.Body>
              <Stack gap={4}>
                <Text fontSize="sm" color="fg.muted">
                  Header row required: <code>barcode,sku,note</code>. Existing barcodes in this job are updated; new ones are added.
                </Text>
                <input
                  ref={fileRef}
                  type="file"
                  accept=".csv,text/csv"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void handleFile(file);
                  }}
                />
                {previewing && <Text fontSize="sm">Previewing…</Text>}
                {previewError && <Text color="fg.error">{previewError}</Text>}
                {diff && <JobDiffTable diff={diff} />}
                {closed && <ReasonField value={reason} onChange={setReason} />}
                <ErrorText error={commit.error} />
              </Stack>
            </Dialog.Body>
            <Dialog.Footer>
              <ButtonGroup size="sm">
                <Button variant="outline" onClick={() => onOpenChange(false)}>
                  Cancel
                </Button>
                <Button
                  disabled={!csvText || !diff || (closed && reason.trim().length === 0)}
                  loading={commit.isPending}
                  onClick={() => {
                    if (!csvText) return;
                    commit.mutate(
                      { csvText, reason: closed ? reason.trim() : undefined },
                      { onSuccess: () => onOpenChange(false) },
                    );
                  }}
                >
                  Commit import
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
  );
}

function JobDiffTable({ diff }: { diff: MappingCsvDiffRow[] }) {
  const count = (s: MappingCsvDiffRow['status']) => diff.filter((r) => r.status === s).length;
  return (
    <Stack gap={3}>
      <HStack>
        <Badge colorPalette="green">{count('add')} add</Badge>
        <Badge colorPalette="blue">{count('change')} change</Badge>
        <Badge colorPalette="gray">{count('unchanged')} unchanged</Badge>
        <Badge colorPalette="red">{count('rejected')} rejected</Badge>
      </HStack>
      <Table.ScrollArea borderWidth="1px" rounded="md" maxH="300px">
        <Table.Root size="sm">
          <Table.Header>
            <Table.Row>
              <Table.ColumnHeader>Row</Table.ColumnHeader>
              <Table.ColumnHeader>Status</Table.ColumnHeader>
              <Table.ColumnHeader>Barcode</Table.ColumnHeader>
              <Table.ColumnHeader>SKU</Table.ColumnHeader>
              <Table.ColumnHeader>Detail</Table.ColumnHeader>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {diff.map((row, i) => (
              <Table.Row key={i}>
                <Table.Cell>{row.rowNumber}</Table.Cell>
                <Table.Cell>
                  <Badge
                    colorPalette={
                      row.status === 'add' ? 'green' : row.status === 'change' ? 'blue' : row.status === 'rejected' ? 'red' : 'gray'
                    }
                  >
                    {row.status}
                  </Badge>
                </Table.Cell>
                <Table.Cell>{row.status === 'rejected' ? row.barcode : row.barcodeNorm}</Table.Cell>
                <Table.Cell>{row.status === 'rejected' ? '—' : row.sku}</Table.Cell>
                <Table.Cell fontSize="xs" color="fg.muted">
                  {row.status === 'change' && `was ${row.previousSku}`}
                  {row.status === 'rejected' && row.reason}
                </Table.Cell>
              </Table.Row>
            ))}
          </Table.Body>
        </Table.Root>
      </Table.ScrollArea>
    </Stack>
  );
}

const OUTCOME_LABEL = {
  added: 'Added to global',
  replaced: 'Replaced global SKU',
  already_global: 'Already global (same SKU)',
  kept_global: 'Kept existing global',
} as const;

/** Promote selected job mappings; if the server answers 409, ask per conflict whether to keep or replace. */
function PromoteDialog({ jobId, ids, onClose }: { jobId: string; ids: string[]; onClose: (done: boolean) => void }) {
  const promote = usePromoteJobMappings(jobId);
  const [conflicts, setConflicts] = useState<PromoteConflict[] | null>(null);
  const [choices, setChoices] = useState<Record<string, ConflictResolution>>({});
  const results = promote.data?.results;

  const submit = (resolutions: Record<string, ConflictResolution>) =>
    promote.mutate(
      { ids, resolutions },
      {
        onError: (err) => {
          if (err instanceof ApiError && err.code === 'promote_conflict') {
            const list = (err.details.conflicts ?? []) as PromoteConflict[];
            setConflicts(list);
            setChoices((prev) => Object.fromEntries(list.map((c) => [c.mappingId, prev[c.mappingId] ?? 'keep_global'])));
          }
        },
      },
    );

  const unexpectedError = promote.error && !(promote.error instanceof ApiError && promote.error.code === 'promote_conflict');

  return (
    <Dialog.Root open onOpenChange={(d) => !d.open && onClose(results !== undefined)} size="lg">
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner>
          <Dialog.Content>
            <Dialog.Header>
              <Dialog.Title>Promote to global mappings</Dialog.Title>
            </Dialog.Header>
            <Dialog.Body>
              <Stack gap={3}>
                {results ? (
                  <Table.Root size="sm">
                    <Table.Body>
                      {results.map((r) => (
                        <Table.Row key={r.mappingId}>
                          <Table.Cell>{r.barcodeNorm}</Table.Cell>
                          <Table.Cell>{OUTCOME_LABEL[r.outcome]}</Table.Cell>
                        </Table.Row>
                      ))}
                    </Table.Body>
                  </Table.Root>
                ) : conflicts ? (
                  <>
                    <Text fontSize="sm">
                      These barcodes already have a global mapping with a different SKU. Choose what to do with each; nothing
                      has been changed yet.
                    </Text>
                    <Table.Root size="sm">
                      <Table.Header>
                        <Table.Row>
                          <Table.ColumnHeader>Barcode</Table.ColumnHeader>
                          <Table.ColumnHeader>Global SKU</Table.ColumnHeader>
                          <Table.ColumnHeader>Job SKU</Table.ColumnHeader>
                          <Table.ColumnHeader>Action</Table.ColumnHeader>
                        </Table.Row>
                      </Table.Header>
                      <Table.Body>
                        {conflicts.map((c) => (
                          <Table.Row key={c.mappingId}>
                            <Table.Cell>{c.barcodeNorm}</Table.Cell>
                            <Table.Cell>{c.globalSku}</Table.Cell>
                            <Table.Cell>{c.jobSku}</Table.Cell>
                            <Table.Cell>
                              <NativeSelect.Root size="sm">
                                <NativeSelect.Field
                                  value={choices[c.mappingId] ?? 'keep_global'}
                                  onChange={(e) =>
                                    setChoices((prev) => ({ ...prev, [c.mappingId]: e.target.value as ConflictResolution }))
                                  }
                                >
                                  <option value="keep_global">Keep global</option>
                                  <option value="replace_global">Replace with job SKU</option>
                                </NativeSelect.Field>
                                <NativeSelect.Indicator />
                              </NativeSelect.Root>
                            </Table.Cell>
                          </Table.Row>
                        ))}
                      </Table.Body>
                    </Table.Root>
                  </>
                ) : (
                  <Text>
                    Copy {ids.length} job mapping{ids.length === 1 ? '' : 's'} into the global mappings, where they apply to
                    every job. The job mappings themselves are kept.
                  </Text>
                )}
                {unexpectedError && <ErrorText error={promote.error} />}
              </Stack>
            </Dialog.Body>
            <Dialog.Footer>
              <ButtonGroup size="sm">
                {results ? (
                  <Button onClick={() => onClose(true)}>Close</Button>
                ) : (
                  <>
                    <Button variant="outline" onClick={() => onClose(false)}>
                      Cancel
                    </Button>
                    <Button loading={promote.isPending} onClick={() => submit(conflicts ? choices : {})}>
                      {conflicts ? 'Apply' : 'Promote'}
                    </Button>
                  </>
                )}
              </ButtonGroup>
            </Dialog.Footer>
            <Dialog.CloseTrigger asChild>
              <CloseButton size="sm" />
            </Dialog.CloseTrigger>
          </Dialog.Content>
        </Dialog.Positioner>
      </Portal>
    </Dialog.Root>
  );
}
