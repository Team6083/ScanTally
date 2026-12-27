import { useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import i18next from '../i18n';
import { Badge, Button, ButtonGroup, CloseButton, Dialog, HStack, Portal, Spinner, Stack, Table, Text } from '@chakra-ui/react';
import { FilterBar } from '@team6083/ui';
import { LuBookOpen, LuDownload, LuUpload } from 'react-icons/lu';
import PageHeader from '../components/PageHeader';
import ResponsiveButton from '../components/ResponsiveButton';
import GenericTable, { type Column } from '../components/GenericTable';
import { QueryState } from '../components/QueryState';
import { useSession } from '../hooks/useSession';
import { useCommitPartbookSkus, useCommitSkusImport, usePartbookSkusPreview, useSkusList } from '../hooks/useSkus';
import { exportSkusCsv, importSkusPreview } from '../api/skus';
import type { SkuCsvDiffRow, SkuRefRow } from '../api/types';

function useColumns(): Column<SkuRefRow>[] {
  const { t } = useTranslation();
  return [
    { dataKey: 'sku', header: t('console.fields.sku'), sortable: true, render: (s) => s.sku },
    { dataKey: 'name', header: t('console.fields.name'), sortable: true, render: (s) => s.name },
    { dataKey: 'imported_at', header: t('console.skus.imported'), sortable: true, render: (s) => new Date(s.imported_at).toLocaleString() },
  ];
}

export default function SkusPage() {
  const { t } = useTranslation();
  const columns = useColumns();
  const [search, setSearch] = useState('');
  const { data, isLoading, error } = useSkusList(search);
  const { data: session } = useSession();
  const [importOpen, setImportOpen] = useState(false);
  const [partbookOpen, setPartbookOpen] = useState(false);

  return (
    <>
      <PageHeader
        title={t('console.skus.title')}
        actions={
          <ButtonGroup size="sm">
            <ResponsiveButton variant="outline" icon={<LuDownload />} label={t('console.csv.export')} onClick={() => void exportSkusCsv()} />
            {session?.isAdmin && session.features.partbookImport && (
              <ResponsiveButton variant="outline" icon={<LuBookOpen />} label={t('console.skus.partbook.button')} onClick={() => setPartbookOpen(true)} />
            )}
            <ResponsiveButton icon={<LuUpload />} label={t('console.csv.import')} onClick={() => setImportOpen(true)} />
          </ButtonGroup>
        }
      />

      <FilterBar mb={4} search={{ value: search, onChange: setSearch, placeholder: t('console.skus.searchPlaceholder') }} />

      <QueryState isLoading={isLoading} error={error} hasData={data !== undefined}>
        <GenericTable
          items={data?.skus ?? []}
          columns={columns}
          keyFn={(s) => s.sku}
          defaultSortBy={['sku', 1]}
          emptyMessage={t('console.skus.empty')}
        />
      </QueryState>

      <SkusImportDialog open={importOpen} onOpenChange={setImportOpen} />
      <PartbookImportDialog open={partbookOpen} onOpenChange={setPartbookOpen} />
    </>
  );
}

function SkusImportDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { t } = useTranslation();
  const fileRef = useRef<HTMLInputElement>(null);
  const [csvText, setCsvText] = useState<string | null>(null);
  const [diff, setDiff] = useState<SkuCsvDiffRow[] | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const commitImport = useCommitSkusImport();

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
      const res = await importSkusPreview(text);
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
              <Dialog.Title>{t('console.skus.importTitle')}</Dialog.Title>
            </Dialog.Header>
            <Dialog.Body>
              <Stack gap={4}>
                <Text fontSize="sm" color="fg.muted">
                  <Trans i18nKey="console.skus.importDescription" components={{ code: <code />, strong: <strong /> }} />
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

                {diff && <DiffPreview diff={diff} />}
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
                    commitImport.mutate(csvText, { onSuccess: () => onOpenChange(false) });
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

/** What an import would do: totals, then one row per SKU. */
function DiffPreview({ diff }: { diff: SkuCsvDiffRow[] }) {
  const { t } = useTranslation();
  const count = (status: SkuCsvDiffRow['status']) => diff.filter((r) => r.status === status).length;
  const counts = {
    add: count('add'),
    change: count('change'),
    unchanged: count('unchanged'),
    rejected: count('rejected'),
    remove: count('remove'),
  };

  return (
    <Stack gap={3}>
      <HStack>
        <Badge colorPalette="green">{t('console.csv.countAdd', { count: counts.add })}</Badge>
        <Badge colorPalette="blue">{t('console.csv.countChange', { count: counts.change })}</Badge>
        <Badge colorPalette="gray">{t('console.csv.countUnchanged', { count: counts.unchanged })}</Badge>
        <Badge colorPalette="orange">{t('console.csv.countRemove', { count: counts.remove })}</Badge>
        <Badge colorPalette="red">{t('console.csv.countRejected', { count: counts.rejected })}</Badge>
      </HStack>
      <Table.ScrollArea borderWidth="1px" rounded="md" maxH="300px">
        <Table.Root size="sm">
          <Table.Header>
            <Table.Row>
              <Table.ColumnHeader>{t('console.fields.status')}</Table.ColumnHeader>
              <Table.ColumnHeader>{t('console.fields.sku')}</Table.ColumnHeader>
              <Table.ColumnHeader>{t('console.fields.detail')}</Table.ColumnHeader>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {diff.map((row, i) => (
              <Table.Row key={i}>
                <Table.Cell>
                  <Badge
                    colorPalette={
                      row.status === 'add'
                        ? 'green'
                        : row.status === 'change'
                          ? 'blue'
                          : row.status === 'remove'
                            ? 'orange'
                            : row.status === 'rejected'
                              ? 'red'
                              : 'gray'
                    }
                  >
                    {t(`console.csv.diffStatus.${row.status}`)}
                  </Badge>
                </Table.Cell>
                <Table.Cell>{row.sku}</Table.Cell>
                <Table.Cell fontSize="xs" color="fg.muted">
                  {row.status === 'change' && `${row.name} (${t('console.csv.wasName', { name: row.previousName })})`}
                  {row.status === 'rejected' && row.reason}
                  {(row.status === 'add' || row.status === 'remove') && row.name}
                </Table.Cell>
              </Table.Row>
            ))}
          </Table.Body>
        </Table.Root>
      </Table.ScrollArea>
    </Stack>
  );
}

function PartbookImportDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { t } = useTranslation();
  const preview = usePartbookSkusPreview(open);
  const commitImport = useCommitPartbookSkus();
  // Reopening the dialog reads partbook again; the previous preview must not be shown or imported
  // while that runs, nor after it failed (the query keeps its last data then).
  const data = preview.isFetching || preview.isError ? undefined : preview.data;
  const hasChanges = data?.diff.some((r) => r.status === 'add' || r.status === 'change') ?? false;

  const close = () => {
    commitImport.reset();
    onOpenChange(false);
  };
  // A running import finishes regardless, so the dialog stays until its outcome is known.
  const cancel = () => {
    if (!commitImport.isPending) close();
  };

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(d) => {
        if (!d.open) cancel();
      }}
      size="xl"
    >
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner>
          <Dialog.Content>
            <Dialog.Header>
              <Dialog.Title>{t('console.skus.partbook.title')}</Dialog.Title>
            </Dialog.Header>
            <Dialog.Body>
              <Stack gap={4}>
                <Text fontSize="sm" color="fg.muted">
                  <Trans i18nKey="console.skus.partbook.description" components={{ strong: <strong /> }} />
                </Text>

                {preview.isFetching && (
                  <HStack gap={2}>
                    <Spinner size="sm" />
                    <Text fontSize="sm">{t('console.skus.partbook.loading')}</Text>
                  </HStack>
                )}
                {!preview.isFetching && preview.error && (
                  <HStack justify="space-between">
                    <Text color="fg.error">{preview.error.message}</Text>
                    <Button size="xs" variant="outline" onClick={() => void preview.refetch()}>
                      {t('console.skus.partbook.retry')}
                    </Button>
                  </HStack>
                )}

                {data && data.diff.length === 0 && <Text fontSize="sm">{t('console.skus.partbook.empty')}</Text>}
                {data && data.diff.length > 0 && <DiffPreview diff={data.diff} />}
                {data && data.withoutSku > 0 && (
                  <Text fontSize="xs" color="fg.muted">
                    {t('console.skus.partbook.withoutSku', { count: data.withoutSku })}
                  </Text>
                )}
                {commitImport.error && <Text color="fg.error">{commitImport.error.message}</Text>}
              </Stack>
            </Dialog.Body>
            <Dialog.Footer>
              <ButtonGroup size="sm">
                <Button variant="outline" disabled={commitImport.isPending} onClick={cancel}>
                  {t('common.cancel')}
                </Button>
                <Button
                  disabled={!data || !hasChanges}
                  loading={commitImport.isPending}
                  onClick={() => {
                    if (data) commitImport.mutate(data.csv, { onSuccess: close });
                  }}
                >
                  {t('console.csv.commit')}
                </Button>
              </ButtonGroup>
            </Dialog.Footer>
            <Dialog.CloseTrigger asChild>
              <CloseButton size="sm" disabled={commitImport.isPending} />
            </Dialog.CloseTrigger>
          </Dialog.Content>
        </Dialog.Positioner>
      </Portal>
    </Dialog.Root>
  );
}
