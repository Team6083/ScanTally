import { useRef, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import i18next from '../i18n';
import { Badge, Button, ButtonGroup, CloseButton, Dialog, HStack, Icon, Portal, Stack, Table, Text } from '@chakra-ui/react';
import { FilterBar } from '@team6083/ui';
import { LuDownload, LuUpload } from 'react-icons/lu';
import PageHeader from '../components/PageHeader';
import GenericTable, { type Column } from '../components/GenericTable';
import { QueryState } from '../components/QueryState';
import { useCommitSkusImport, useSkusList } from '../hooks/useSkus';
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
  const [importOpen, setImportOpen] = useState(false);

  return (
    <>
      <PageHeader
        title={t('console.skus.title')}
        actions={
          <ButtonGroup size="sm">
            <Button variant="outline" onClick={() => void exportSkusCsv()} aria-label={t('console.csv.export')}>
              <Icon>
                <LuDownload />
              </Icon>
              <Text as="span" hideBelow="sm">{t('console.csv.export')}</Text>
            </Button>
            <Button onClick={() => setImportOpen(true)} aria-label={t('console.csv.import')}>
              <Icon>
                <LuUpload />
              </Icon>
              <Text as="span" hideBelow="sm">{t('console.csv.import')}</Text>
            </Button>
          </ButtonGroup>
        }
      />

      <FilterBar mb={4} search={{ value: search, onChange: setSearch, placeholder: t('console.skus.searchPlaceholder') }} />

      <QueryState isLoading={isLoading} error={error}>
        <GenericTable
          items={data?.skus ?? []}
          columns={columns}
          keyFn={(s) => s.sku}
          defaultSortBy={['sku', 1]}
          emptyMessage={t('console.skus.empty')}
        />
      </QueryState>

      <SkusImportDialog open={importOpen} onOpenChange={setImportOpen} />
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

  const counts = diff
    ? {
        add: diff.filter((r) => r.status === 'add').length,
        change: diff.filter((r) => r.status === 'change').length,
        unchanged: diff.filter((r) => r.status === 'unchanged').length,
        rejected: diff.filter((r) => r.status === 'rejected').length,
        remove: diff.filter((r) => r.status === 'remove').length,
      }
    : null;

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

                {diff && counts && (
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
                                {row.status === 'change' && t('console.csv.wasName', { name: row.previousName })}
                                {row.status === 'rejected' && row.reason}
                                {(row.status === 'add' || row.status === 'remove') && row.name}
                              </Table.Cell>
                            </Table.Row>
                          ))}
                        </Table.Body>
                      </Table.Root>
                    </Table.ScrollArea>
                  </Stack>
                )}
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
