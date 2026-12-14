import { useMemo, useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';

import { Badge, Button, ButtonGroup, CloseButton, Dialog, Field, HStack, Input, NativeSelect, Portal, Stack, Text, } from '@chakra-ui/react';
import { DataTable, EmptyState, SelectionBar, type DataColumn } from '@team6083/ui';
import { LuArrowUpToLine, LuDownload, LuLink, LuPencil, LuPlus, LuTrash2, LuUpload } from 'react-icons/lu';

import { ApiError } from '../../api/client';
import { exportJobMappingsCsv, importJobMappings } from '../../api/jobMappings';
import type { ConflictResolution, JobMappingDto, MappingPreviewRow, PromoteConflict } from '../../api/types';
import ConversionHint from '../../components/ConversionHint';
import { QueryState } from '../../components/QueryState';
import ResponsiveButton from '../../components/ResponsiveButton';
import {
  useCommitJobMappingsImport,
  useCreateJobMapping,
  useDeleteJobMapping,
  useJobMappingsList,
  usePromoteJobMappings,
  useUpdateJobMapping,
} from '../../hooks/useJobMappings';
import { useConvertedBarcode } from '../../hooks/useConversionRules';
import i18next from '../../i18n';
import { useJobContext } from './useJobContext';

export default function JobMappingsTab() {
  const { t } = useTranslation();
  const { job, session } = useJobContext();
  const isAdmin = session?.isAdmin ?? false;
  const closed = job.status === 'closed';
  // Open/paused jobs: editors may edit. Closed: editing is a correction, admin only, with a reason.
  const canWrite = closed ? isAdmin : job.myAccess !== 'viewer';
  const { data, isLoading, error } = useJobMappingsList(job.id);
  const [editTarget, setEditTarget] = useState<JobMappingDto | 'new' | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<JobMappingDto | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [promoteIds, setPromoteIds] = useState<string[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const mappings = useMemo(() => data?.mappings ?? [], [data]);
  // Only count picks that are still in the list: rows can disappear (delete, poll refetch) while
  // their ids stay in `selected`, and promote must not send them.
  const picked = useMemo(() => mappings.filter((m) => selected.has(m.id)).map((m) => m.id), [mappings, selected]);

  const columns: DataColumn<JobMappingDto>[] = [
    { key: 'barcode', header: t('console.fields.barcode'), priority: 'primary', cell: (m) => m.barcodeNorm },
    { key: 'sku', header: t('console.fields.sku'), cell: (m) => m.sku },
    { key: 'note', header: t('console.fields.note'), priority: 'secondary', cell: (m) => m.note ?? '—' },
    {
      key: 'setBy',
      header: t('console.jobMappings.setBy'),
      cell: (m) =>
        m.createdByScanner ? (
          <Badge colorPalette="blue" title={m.createdByScanner.deviceId}>
            {t('console.jobMappings.setByScanner', {
              name: m.createdByScanner.scannerName ?? '?',
              device: m.createdByScanner.deviceId.slice(0, 8),
            })}
          </Badge>
        ) : (
          <Text color="fg.muted" fontSize="xs">
            {t('console.jobMappings.setByConsole')}
          </Text>
        ),
    },
    {
      key: 'global',
      header: t('console.jobMappings.globalMapping'),
      cell: (m) => (
        <HStack gap={1} wrap="wrap">
          {m.overridesGlobal.map((g) => (
            <Badge key={g.id} colorPalette={g.sku === m.sku ? 'gray' : 'orange'}>
              {g.sku === m.sku ? t('console.jobMappings.sameAsGlobal', { sku: g.sku }) : t('console.jobMappings.overrides', { sku: g.sku })}
            </Badge>
          ))}
          {m.promotedAt && <Badge colorPalette="green">{t('console.jobMappings.promoted')}</Badge>}
          {m.overridesGlobal.length === 0 && !m.promotedAt && (
            <Text color="fg.muted" fontSize="xs">
              {t('console.jobMappings.jobOnly')}
            </Text>
          )}
        </HStack>
      ),
    },
  ];

  return (<>
    <Text fontSize="sm" color="fg.muted">
      {t('console.jobMappings.description')}
      {closed && t('console.jobMappings.closedNote')}
    </Text>

    <Stack gap={2}>
      <HStack justify="flex-end">
        <ButtonGroup size="sm">
          <ResponsiveButton variant="outline" icon={<LuDownload />} label={t('console.csv.export')} onClick={() => void exportJobMappingsCsv(job.id)} />
          {/* No fragment here: ButtonGroup clones its direct children with data-group-item. */}
          {canWrite && (
            <ResponsiveButton variant="outline" icon={<LuUpload />} label={t('console.csv.import')} onClick={() => setImportOpen(true)} />
          )}
          {canWrite && <ResponsiveButton icon={<LuPlus />} label={t('console.mappings.add')} onClick={() => setEditTarget('new')} />}
        </ButtonGroup>
      </HStack>

      <QueryState isLoading={isLoading} error={error} hasData={data !== undefined}>
        <DataTable
          rows={mappings}
          columns={columns}
          getRowId={(m) => m.id}
          selection={isAdmin ? { selected: picked, onChange: (ids) => setSelected(new Set(ids)) } : undefined}
          rowActions={canWrite ? (m) => [
            { value: 'edit', label: t('console.jobMappings.edit'), icon: <LuPencil />, onSelect: () => setEditTarget(m) },
            { value: 'delete', label: t('common.delete'), icon: <LuTrash2 />, danger: true, onSelect: () => setDeleteTarget(m) },
          ] : undefined}
          empty={<EmptyState title={t('console.jobMappings.empty')} icon={<LuLink />} />}
        />
      </QueryState>

      {isAdmin && (
        // One line on a phone: the count, clear and an icon-only promote fit; with its label the
        // promote button wrapped onto a second row. (Showing promote's full label instead needs
        // SelectionBar to let its own "Clear selection" button go icon-only — not supported yet.)
        <SelectionBar count={picked.length} onClear={() => setSelected(new Set())} wrap="nowrap">
          <ResponsiveButton size="sm" icon={<LuArrowUpToLine />} label={t('console.jobMappings.promote')} onClick={() => setPromoteIds(picked)} />
        </SelectionBar>
      )}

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
  </>);
}

function ReasonField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const { t } = useTranslation();
  return (
    <Field.Root required>
      <Field.Label>
        {t('console.fields.reason')} <Field.RequiredIndicator />
      </Field.Label>
      <Input value={value} onChange={(e) => onChange(e.target.value)} placeholder={t('console.jobMappings.reasonPlaceholder')} />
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
  const { t } = useTranslation();
  const existing = target === 'new' ? null : target;
  // "Use X" on a hint turns an edit into creating the mapping for the converted code.
  const [isNew, setIsNew] = useState(existing === null);
  const [barcode, setBarcode] = useState(existing?.barcodeNorm ?? '');
  const [sku, setSku] = useState(existing?.sku ?? '');
  const [note, setNote] = useState(existing?.note ?? '');
  const [reason, setReason] = useState('');
  /** The converted code a rule rewrote the barcode to, reported by the save that just succeeded. */
  const [savedHint, setSavedHint] = useState<string | null>(null);
  const create = useCreateJobMapping(jobId);
  const update = useUpdateJobMapping(jobId);
  const reasonOk = !closed || reason.trim().length > 0;
  const liveHint = useConvertedBarcode(barcode, jobId);
  const applyConverted = (code: string) => {
    setBarcode(code);
    setIsNew(true);
    setSavedHint(null);
    create.reset();
    update.reset();
  };
  const saved = (res: { convertedBarcode: string | null }) => (res.convertedBarcode === null ? onClose() : setSavedHint(res.convertedBarcode));

  return (
    <Dialog.Root open onOpenChange={(d) => !d.open && onClose()}>
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner>
          <Dialog.Content>
            <Dialog.Header>
              <Dialog.Title>{isNew ? t('console.jobMappings.add') : t('console.jobMappings.edit')}</Dialog.Title>
            </Dialog.Header>
            <Dialog.Body>
              <Stack gap={3}>
                <Field.Root required disabled={!isNew || savedHint !== null}>
                  <Field.Label>
                    {t('console.fields.barcode')} <Field.RequiredIndicator />
                  </Field.Label>
                  <Input value={barcode} onChange={(e) => setBarcode(e.target.value)} />
                </Field.Root>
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
                {closed && <ReasonField value={reason} onChange={setReason} />}
                {savedHint !== null ? (
                  <ConversionHint saved code={savedHint} onUse={() => applyConverted(savedHint)} />
                ) : (
                  liveHint !== null && <ConversionHint code={liveHint} onUse={() => applyConverted(liveHint)} />
                )}
                <ErrorText error={create.error ?? update.error} />
              </Stack>
            </Dialog.Body>
            <Dialog.Footer>
              <ButtonGroup size="sm">
                <Button variant="outline" onClick={onClose}>
                  {savedHint !== null ? t('common.close') : t('common.cancel')}
                </Button>
                {savedHint === null && (
                  <Button
                    loading={create.isPending || update.isPending}
                    disabled={barcode.trim().length === 0 || sku.trim().length === 0 || !reasonOk}
                    onClick={() => {
                      const reasonValue = closed ? reason.trim() : undefined;
                      if (isNew) {
                        create.mutate(
                          { barcode: barcode.trim(), sku: sku.trim(), note: note.trim() || undefined, reason: reasonValue },
                          { onSuccess: saved },
                        );
                      } else if (existing) {
                        update.mutate(
                          { id: existing.id, body: { sku: sku.trim(), note: note.trim() || null, reason: reasonValue } },
                          { onSuccess: saved },
                        );
                      }
                    }}
                  >
                    {t('common.save')}
                  </Button>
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
  const { t } = useTranslation();
  const [reason, setReason] = useState('');
  const del = useDeleteJobMapping(jobId);

  return (
    <Dialog.Root open onOpenChange={(d) => !d.open && onClose()}>
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner>
          <Dialog.Content>
            <Dialog.Header>
              <Dialog.Title>{t('console.jobMappings.deleteTitle')}</Dialog.Title>
            </Dialog.Header>
            <Dialog.Body>
              <Stack gap={3}>
                <Text>{t('console.jobMappings.deleteDescription', { barcode: target.barcodeNorm })}</Text>
                {closed && <ReasonField value={reason} onChange={setReason} />}
                <ErrorText error={del.error} />
              </Stack>
            </Dialog.Body>
            <Dialog.Footer>
              <ButtonGroup size="sm">
                <Button variant="outline" onClick={onClose}>
                  {t('common.cancel')}
                </Button>
                <Button
                  colorPalette="red"
                  loading={del.isPending}
                  disabled={closed && reason.trim().length === 0}
                  onClick={() => del.mutate({ id: target.id, reason: closed ? reason.trim() : undefined }, { onSuccess: onClose })}
                >
                  {t('common.delete')}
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
  const { t } = useTranslation();
  const fileRef = useRef<HTMLInputElement>(null);
  const [csvText, setCsvText] = useState<string | null>(null);
  const [diff, setDiff] = useState<MappingPreviewRow[] | null>(null);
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
      setPreviewError(err instanceof Error ? err.message : i18next.t('console.errors.previewFailed'));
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
              <Dialog.Title>{t('console.jobMappings.importTitle')}</Dialog.Title>
            </Dialog.Header>
            <Dialog.Body>
              <Stack gap={4}>
                <Text fontSize="sm" color="fg.muted">
                  <Trans i18nKey="console.jobMappings.importDescription" components={{ code: <code /> }} />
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
                {previewing && <Text fontSize="sm">{t('console.csv.previewing')}</Text>}
                {previewError && <Text color="fg.error">{previewError}</Text>}
                {diff && <JobDiffTable diff={diff} />}
                {closed && <ReasonField value={reason} onChange={setReason} />}
                <ErrorText error={commit.error} />
              </Stack>
            </Dialog.Body>
            <Dialog.Footer>
              <ButtonGroup size="sm">
                <Button variant="outline" onClick={() => onOpenChange(false)}>
                  {t('common.cancel')}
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
                  {t('console.csv.commit')}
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

function JobDiffTable({ diff }: { diff: MappingPreviewRow[] }) {
  const { t } = useTranslation();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const diffColumns: DataColumn<MappingPreviewRow>[] = [
    { key: 'row', header: t('console.fields.row'), numeric: true, cell: (r) => r.rowNumber },
    {
      key: 'status',
      header: t('console.fields.status'),
      cell: (r) => (
        <Badge colorPalette={r.status === 'add' ? 'green' : r.status === 'change' ? 'blue' : r.status === 'rejected' ? 'red' : 'gray'}>
          {t(`console.csv.diffStatus.${r.status}`)}
        </Badge>
      ),
    },
    { key: 'barcode', header: t('console.fields.barcode'), priority: 'primary', cell: (r) => (r.status === 'rejected' ? r.barcode : r.barcodeNorm) },
    { key: 'sku', header: t('console.fields.sku'), cell: (r) => (r.status === 'rejected' ? '—' : r.sku) },
    {
      key: 'detail',
      header: t('console.fields.detail'),
      cell: (r) => (
        <Text fontSize="xs" color="fg.muted">
          {r.status === 'change' && t('console.csv.wasSku', { sku: r.previousSku })}
          {r.status === 'rejected' && r.reason}
          {r.convertedBarcode && <Text as="span" display="block">{t('console.convertHint.previewMarker', { code: r.convertedBarcode })}</Text>}
        </Text>
      ),
    },
  ];
  const count = (s: MappingPreviewRow['status']) => diff.filter((r) => r.status === s).length;
  return (
    <Stack gap={3}>
      <HStack>
        <Badge colorPalette="green">{t('console.csv.countAdd', { count: count('add') })}</Badge>
        <Badge colorPalette="blue">{t('console.csv.countChange', { count: count('change') })}</Badge>
        <Badge colorPalette="gray">{t('console.csv.countUnchanged', { count: count('unchanged') })}</Badge>
        <Badge colorPalette="red">{t('console.csv.countRejected', { count: count('rejected') })}</Badge>
      </HStack>
      <DataTable
        rows={diff}
        columns={diffColumns}
        getRowId={(r) => String(r.rowNumber)}
        pagination={{ page, pageSize, onPageChange: setPage, onPageSizeChange: setPageSize }}
      />
    </Stack>
  );
}

/** Promote selected job mappings; if the server answers 409, ask per conflict whether to keep or replace. */
function PromoteDialog({ jobId, ids, onClose }: { jobId: string; ids: string[]; onClose: (done: boolean) => void }) {
  const { t } = useTranslation();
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

  const resultColumns: DataColumn<NonNullable<typeof results>[number]>[] = [
    { key: 'barcode', header: t('console.fields.barcode'), priority: 'primary', cell: (r) => r.barcodeNorm },
    { key: 'outcome', header: t('console.jobMappings.action'), cell: (r) => t(`console.jobMappings.outcome.${r.outcome}`) },
  ];
  const conflictColumns: DataColumn<PromoteConflict>[] = [
    { key: 'barcode', header: t('console.fields.barcode'), priority: 'primary', cell: (c) => c.barcodeNorm },
    { key: 'globalSku', header: t('console.jobMappings.globalSku'), cell: (c) => c.globalSku },
    { key: 'jobSku', header: t('console.jobMappings.jobSku'), cell: (c) => c.jobSku },
    {
      key: 'action',
      header: t('console.jobMappings.action'),
      cell: (c) => (
        <NativeSelect.Root size="sm">
          <NativeSelect.Field
            value={choices[c.mappingId] ?? 'keep_global'}
            onChange={(e) => setChoices((prev) => ({ ...prev, [c.mappingId]: e.target.value as ConflictResolution }))}
          >
            <option value="keep_global">{t('console.jobMappings.keepGlobal')}</option>
            <option value="replace_global">{t('console.jobMappings.replaceGlobal')}</option>
          </NativeSelect.Field>
          <NativeSelect.Indicator />
        </NativeSelect.Root>
      ),
    },
  ];

  const unexpectedError = promote.error && !(promote.error instanceof ApiError && promote.error.code === 'promote_conflict');

  return (
    <Dialog.Root open onOpenChange={(d) => !d.open && onClose(results !== undefined)} size="lg">
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner>
          <Dialog.Content>
            <Dialog.Header>
              <Dialog.Title>{t('console.jobMappings.promoteDialogTitle')}</Dialog.Title>
            </Dialog.Header>
            <Dialog.Body>
              <Stack gap={3}>
                {results ? (
<DataTable
                    rows={results}
                    columns={resultColumns}
                    getRowId={(r) => r.mappingId}
                  />
                ) : conflicts ? (
                  <>
                    <Text fontSize="sm">{t('console.jobMappings.conflictsIntro')}</Text>
<DataTable
                      rows={conflicts}
                      columns={conflictColumns}
                      getRowId={(c) => c.mappingId}
                    />
                  </>
                ) : (
                  <Text>{t('console.jobMappings.promoteIntro', { count: ids.length })}</Text>
                )}
                {unexpectedError && <ErrorText error={promote.error} />}
              </Stack>
            </Dialog.Body>
            <Dialog.Footer>
              <ButtonGroup size="sm">
                {/* Separate conditionals, no fragment: ButtonGroup clones its direct children. */}
                {results && <Button onClick={() => onClose(true)}>{t('common.close')}</Button>}
                {!results && (
                  <Button variant="outline" onClick={() => onClose(false)}>
                    {t('common.cancel')}
                  </Button>
                )}
                {!results && (
                  <Button loading={promote.isPending} onClick={() => submit(conflicts ? choices : {})}>
                    {conflicts ? t('console.jobMappings.apply') : t('console.jobMappings.promote')}
                  </Button>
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
