import { useMemo, useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';

import { Badge, Button, ButtonGroup, CloseButton, Dialog, Field, HStack, Input, Portal, Stack, Table, Text } from '@chakra-ui/react';
import { FilterBar } from '@team6083/ui';
import { LuDownload, LuPencil, LuPlus, LuTrash2, LuUpload } from 'react-icons/lu';

import { exportMappingsCsv, importMappingsPreview } from '../api/mappings';
import type { MappingDto, MappingPreviewRow } from '../api/types';
import ConfirmDialog from '../components/ConfirmDialog';
import ConversionHint from '../components/ConversionHint';
import GenericTable, { type Column } from '../components/GenericTable';
import PageHeader from '../components/PageHeader';
import ResponsiveButton from '../components/ResponsiveButton';
import { QueryState } from '../components/QueryState';
import {
  useCommitMappingsImport,
  useCreateMapping,
  useDeleteMapping,
  useMappingsList,
  useUpdateMapping,
} from '../hooks/useMappings';
import { useConvertedBarcode } from '../hooks/useConversionRules';
import { useSkusList } from '../hooks/useSkus';
import i18next from '../i18n';

export default function MappingsPage() {
  const { t } = useTranslation();
  const [search, setSearch] = useState('');
  const { data, isLoading, error } = useMappingsList(search);
  const [editTarget, setEditTarget] = useState<MappingDto | 'new' | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<MappingDto | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const deleteMapping = useDeleteMapping();
  const { data: skuData } = useSkusList('');
  const skuNames = useMemo(() => new Map((skuData?.skus ?? []).map((s) => [s.sku, s.name])), [skuData]);

  const columns: Column<MappingDto>[] = [
    {
      dataKey: 'barcodeNorm',
      header: t('console.fields.barcode'),
      sortable: true,
      render: (m) => (
        <HStack>
          <Text>{m.barcodeNorm}</Text>
          {m.conflict && <Badge colorPalette="red">{t('console.mappings.conflict')}</Badge>}
        </HStack>
      ),
    },
    { dataKey: 'sku', header: t('console.fields.sku'), sortable: true, render: (m) => m.sku },
    {
      dataKey: 'name',
      header: t('console.fields.name'),
      render: (m) => skuNames.get(m.sku) ?? <Text as="span" color="fg.muted">—</Text>,
    },
    { dataKey: 'note', header: t('console.fields.note'), render: (m) => m.note ?? '—' },
    {
      dataKey: 'overriddenByJobs',
      header: t('console.mappings.overriddenBy'),
      sortable: true,
      render: (m) =>
        m.overriddenByJobs > 0 ? (
          <Badge colorPalette="orange">
            {t('console.mappings.overriddenByJobs', { count: m.overriddenByJobs })}
          </Badge>
        ) : (
          '—'
        ),
    },
  ];

  return (
    <>
      <PageHeader
        title={t('console.mappings.title')}
        subtitle={t('console.mappings.subtitle')}
        actions={
          <ButtonGroup size="sm">
            <ResponsiveButton variant="outline" icon={<LuDownload />} label={t('console.csv.export')} onClick={() => void exportMappingsCsv()} />
            <ResponsiveButton variant="outline" icon={<LuUpload />} label={t('console.csv.import')} onClick={() => setImportOpen(true)} />
            <ResponsiveButton icon={<LuPlus />} label={t('console.mappings.add')} onClick={() => setEditTarget('new')} />
          </ButtonGroup>
        }
      />

      <FilterBar mb={4} search={{ value: search, onChange: setSearch, placeholder: t('console.mappings.searchPlaceholder') }} />

      <QueryState isLoading={isLoading} error={error} hasData={data !== undefined}>
        <GenericTable
          items={data?.mappings ?? []}
          columns={columns}
          keyFn={(m) => m.id}
          defaultSortBy={['barcodeNorm', 1]}
          emptyMessage={t('console.mappings.empty')}
          rowActions={(item) => [
            { value: 'edit', label: t('console.mappings.edit'), icon: <LuPencil />, onSelect: () => setEditTarget(item) },
            { value: 'delete', label: t('common.delete'), icon: <LuTrash2 />, onSelect: () => setDeleteTarget(item), danger: true },
          ]}
        />
      </QueryState>

      {editTarget && <MappingEditDialog target={editTarget} onClose={() => setEditTarget(null)} />}

      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => !open && setDeleteTarget(null)}
        title={t('console.mappings.deleteTitle')}
        destructive
        confirmLabel={t('common.delete')}
        description={deleteTarget ? t('console.mappings.deleteDescription', { barcode: deleteTarget.barcodeNorm }) : ''}
        isLoading={deleteMapping.isPending}
        onConfirm={() => {
          if (!deleteTarget) return;
          deleteMapping.mutate(deleteTarget.id, { onSuccess: () => setDeleteTarget(null) });
        }}
      />

      <MappingsImportDialog open={importOpen} onOpenChange={setImportOpen} />
    </>
  );
}

function MappingEditDialog({ target, onClose }: { target: MappingDto | 'new'; onClose: () => void }) {
  const { t } = useTranslation();
  const existing = target === 'new' ? null : target;
  // "Use X" on a hint turns an edit into creating the mapping for the converted code.
  const [isNew, setIsNew] = useState(existing === null);
  const [barcode, setBarcode] = useState(existing?.barcodeNorm ?? '');
  const [sku, setSku] = useState(existing?.sku ?? '');
  const [note, setNote] = useState(existing?.note ?? '');
  /** The converted code a rule rewrote the barcode to, reported by the save that just succeeded. */
  const [savedHint, setSavedHint] = useState<string | null>(null);
  const createMapping = useCreateMapping();
  const updateMapping = useUpdateMapping();
  const pending = createMapping.isPending || updateMapping.isPending;
  const error = createMapping.error ?? updateMapping.error;
  const liveHint = useConvertedBarcode(barcode);
  const applyConverted = (code: string) => {
    setBarcode(code);
    setIsNew(true);
    setSavedHint(null);
    createMapping.reset();
    updateMapping.reset();
  };
  const saved = (res: { convertedBarcode: string | null }) => (res.convertedBarcode === null ? onClose() : setSavedHint(res.convertedBarcode));

  return (
    <Dialog.Root open onOpenChange={(d) => !d.open && onClose()}>
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner>
          <Dialog.Content>
            <Dialog.Header>
              <Dialog.Title>{isNew ? t('console.mappings.add') : t('console.mappings.edit')}</Dialog.Title>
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
                {savedHint !== null ? (
                  <ConversionHint saved code={savedHint} onUse={() => applyConverted(savedHint)} />
                ) : (
                  liveHint !== null && <ConversionHint code={liveHint} onUse={() => applyConverted(liveHint)} />
                )}
                {error && (
                  <Field.Root invalid>
                    <Field.ErrorText>{(error as Error).message}</Field.ErrorText>
                  </Field.Root>
                )}
              </Stack>
            </Dialog.Body>
            <Dialog.Footer>
              <ButtonGroup size="sm">
                <Button variant="outline" onClick={onClose}>
                  {savedHint !== null ? t('common.close') : t('common.cancel')}
                </Button>
                {savedHint === null && (
                  <Button
                    loading={pending}
                    disabled={barcode.trim().length === 0 || sku.trim().length === 0}
                    onClick={() => {
                      if (isNew) {
                        createMapping.mutate({ barcode: barcode.trim(), sku: sku.trim(), note: note.trim() || undefined }, { onSuccess: saved });
                      } else if (existing) {
                        updateMapping.mutate({ id: existing.id, body: { sku: sku.trim(), note: note.trim() || null } }, { onSuccess: saved });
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

function MappingsImportDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { t } = useTranslation();
  const fileRef = useRef<HTMLInputElement>(null);
  const [csvText, setCsvText] = useState<string | null>(null);
  const [diff, setDiff] = useState<MappingPreviewRow[] | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const commitImport = useCommitMappingsImport();

  const reset = () => {
    setCsvText(null);
    setDiff(null);
    setPreviewError(null);
    if (fileRef.current) fileRef.current.value = '';
  };

  async function handleFile(file: File) {
    const text = await file.text();
    setCsvText(text);
    setPreviewing(true);
    setPreviewError(null);
    try {
      const res = await importMappingsPreview(text);
      setDiff(res.diff);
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
              <Dialog.Title>{t('console.mappings.importTitle')}</Dialog.Title>
            </Dialog.Header>
            <Dialog.Body>
              <Stack gap={4}>
                <Text fontSize="sm" color="fg.muted">
                  <Trans i18nKey="console.mappings.importDescription" components={{ code: <code /> }} />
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

                {diff && <MappingDiffTable diff={diff} />}
              </Stack>
            </Dialog.Body>
            <Dialog.Footer>
              <ButtonGroup size="sm">
                <Button variant="outline" onClick={() => onOpenChange(false)}>
                  {t('common.cancel')}
                </Button>
                <Button
                  disabled={!csvText || !diff}
                  loading={commitImport.isPending}
                  onClick={() => {
                    if (!csvText) return;
                    commitImport.mutate(csvText, {
                      onSuccess: () => onOpenChange(false),
                    });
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

function MappingDiffTable({ diff }: { diff: MappingPreviewRow[] }) {
  const { t } = useTranslation();
  const counts = {
    add: diff.filter((r) => r.status === 'add').length,
    change: diff.filter((r) => r.status === 'change').length,
    unchanged: diff.filter((r) => r.status === 'unchanged').length,
    rejected: diff.filter((r) => r.status === 'rejected').length,
  };

  return (
    <Stack gap={3}>
      <HStack>
        <Badge colorPalette="green">{t('console.csv.countAdd', { count: counts.add })}</Badge>
        <Badge colorPalette="blue">{t('console.csv.countChange', { count: counts.change })}</Badge>
        <Badge colorPalette="gray">{t('console.csv.countUnchanged', { count: counts.unchanged })}</Badge>
        <Badge colorPalette="red">{t('console.csv.countRejected', { count: counts.rejected })}</Badge>
      </HStack>
      <Table.ScrollArea borderWidth="1px" rounded="md" maxH="300px">
        <Table.Root size="sm">
          <Table.Header>
            <Table.Row>
              <Table.ColumnHeader>{t('console.fields.row')}</Table.ColumnHeader>
              <Table.ColumnHeader>{t('console.fields.status')}</Table.ColumnHeader>
              <Table.ColumnHeader>{t('console.fields.barcode')}</Table.ColumnHeader>
              <Table.ColumnHeader>{t('console.fields.sku')}</Table.ColumnHeader>
              <Table.ColumnHeader>{t('console.fields.detail')}</Table.ColumnHeader>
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
                    {t(`console.csv.diffStatus.${row.status}`)}
                  </Badge>
                </Table.Cell>
                <Table.Cell>{row.status === 'rejected' ? row.barcode : row.barcodeNorm}</Table.Cell>
                <Table.Cell>{row.status === 'rejected' ? '—' : row.sku}</Table.Cell>
                <Table.Cell fontSize="xs" color="fg.muted">
                  {row.status === 'change' && t('console.csv.wasSku', { sku: row.previousSku })}
                  {row.status === 'rejected' && row.reason}
                  {row.convertedBarcode && <Text as="span" display="block">{t('console.convertHint.previewMarker', { code: row.convertedBarcode })}</Text>}
                </Table.Cell>
              </Table.Row>
            ))}
          </Table.Body>
        </Table.Root>
      </Table.ScrollArea>
    </Stack>
  );
}

