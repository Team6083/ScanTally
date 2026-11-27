import { useMemo, useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import i18next from '../i18n';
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
  Portal,
  Stack,
  Table,
  Text,
} from '@chakra-ui/react';
import { LuDownload, LuPencil, LuPlus, LuTrash2, LuUpload } from 'react-icons/lu';
import PageHeader from '../components/PageHeader';
import GenericTable, { type Column } from '../components/GenericTable';
import ConfirmDialog from '../components/ConfirmDialog';
import { QueryState } from '../components/QueryState';
import {
  useCommitMappingsImport,
  useCreateMapping,
  useDeleteMapping,
  useMappingsList,
  useUpdateMapping,
} from '../hooks/useMappings';
import { useSkusList } from '../hooks/useSkus';
import { exportMappingsCsv, importMappingsPreview } from '../api/mappings';
import type { MappingCsvDiffRow, MappingDto } from '../api/types';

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
    {
      dataKey: 'actions',
      header: '',
      render: (m) => (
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
            <Button variant="outline" onClick={() => void exportMappingsCsv()}>
              <Icon>
                <LuDownload />
              </Icon>
              <Text as="span" hideBelow="sm">{t('console.csv.export')}</Text>
            </Button>
            <Button variant="outline" onClick={() => setImportOpen(true)}>
              <Icon>
                <LuUpload />
              </Icon>
              <Text as="span" hideBelow="sm">{t('console.csv.import')}</Text>
            </Button>
            <Button onClick={() => setEditTarget('new')}>
              <Icon>
                <LuPlus />
              </Icon>
              {t('console.mappings.add')}
            </Button>
          </ButtonGroup>
        }
      />

      <Input size="sm" maxW="xs" mb={4} placeholder={t('console.mappings.searchPlaceholder')} value={search} onChange={(e) => setSearch(e.target.value)} />

      <QueryState isLoading={isLoading} error={error}>
        <GenericTable
          items={data?.mappings ?? []}
          columns={columns}
          keyFn={(m) => m.id}
          sortingFn={(a, b, [key, order]) => String(a[key as keyof MappingDto]).localeCompare(String(b[key as keyof MappingDto])) * order}
          defaultSortBy={['barcodeNorm', 1]}
          emptyMessage={t('console.mappings.empty')}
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
  const isNew = target === 'new';
  const [barcode, setBarcode] = useState(isNew ? '' : target.barcodeNorm);
  const [sku, setSku] = useState(isNew ? '' : target.sku);
  const [note, setNote] = useState(isNew ? '' : (target.note ?? ''));
  const createMapping = useCreateMapping();
  const updateMapping = useUpdateMapping();
  const pending = createMapping.isPending || updateMapping.isPending;
  const error = createMapping.error ?? updateMapping.error;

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
                <Field.Root required disabled={!isNew}>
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
                  {t('common.cancel')}
                </Button>
                <Button
                  loading={pending}
                  disabled={barcode.trim().length === 0 || sku.trim().length === 0}
                  onClick={() => {
                    if (isNew) {
                      createMapping.mutate(
                        { barcode: barcode.trim(), sku: sku.trim(), note: note.trim() || undefined },
                        { onSuccess: onClose },
                      );
                    } else {
                      updateMapping.mutate(
                        { id: target.id, body: { sku: sku.trim(), note: note.trim() || null } },
                        { onSuccess: onClose },
                      );
                    }
                  }}
                >
                  {t('common.save')}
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

function MappingsImportDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { t } = useTranslation();
  const fileRef = useRef<HTMLInputElement>(null);
  const [csvText, setCsvText] = useState<string | null>(null);
  const [diff, setDiff] = useState<MappingCsvDiffRow[] | null>(null);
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

function MappingDiffTable({ diff }: { diff: MappingCsvDiffRow[] }) {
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
                </Table.Cell>
              </Table.Row>
            ))}
          </Table.Body>
        </Table.Root>
      </Table.ScrollArea>
    </Stack>
  );
}

