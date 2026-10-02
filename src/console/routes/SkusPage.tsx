import { useRef, useState } from 'react';
import { Badge, Button, ButtonGroup, CloseButton, Dialog, HStack, Icon, Input, Portal, Stack, Table, Text } from '@chakra-ui/react';
import { LuDownload, LuUpload } from 'react-icons/lu';
import PageHeader from '../components/PageHeader';
import GenericTable, { type Column } from '../components/GenericTable';
import { QueryState } from '../components/QueryState';
import { useCommitSkusImport, useSkusList } from '../hooks/useSkus';
import { exportSkusCsv, importSkusPreview } from '../api/skus';
import type { SkuCsvDiffRow, SkuRefRow } from '../api/types';

const columns: Column<SkuRefRow>[] = [
  { dataKey: 'sku', header: 'SKU', sortable: true, render: (s) => s.sku },
  { dataKey: 'name', header: 'Name', sortable: true, render: (s) => s.name },
  { dataKey: 'imported_at', header: 'Imported', sortable: true, render: (s) => new Date(s.imported_at).toLocaleString() },
];

export default function SkusPage() {
  const [search, setSearch] = useState('');
  const { data, isLoading, error } = useSkusList(search);
  const [importOpen, setImportOpen] = useState(false);

  return (
    <>
      <PageHeader
        title="SKU reference"
        actions={
          <ButtonGroup size="sm">
            <Button variant="outline" onClick={() => void exportSkusCsv()}>
              <Icon>
                <LuDownload />
              </Icon>
              Export CSV
            </Button>
            <Button onClick={() => setImportOpen(true)}>
              <Icon>
                <LuUpload />
              </Icon>
              Import CSV
            </Button>
          </ButtonGroup>
        }
      />

      <Input size="sm" maxW="xs" mb={4} placeholder="Search SKU or name" value={search} onChange={(e) => setSearch(e.target.value)} />

      <QueryState isLoading={isLoading} error={error}>
        <GenericTable
          items={data?.skus ?? []}
          columns={columns}
          keyFn={(s) => s.sku}
          sortingFn={(a, b, [key, order]) => String(a[key as keyof SkuRefRow]).localeCompare(String(b[key as keyof SkuRefRow])) * order}
          defaultSortBy={['sku', 1]}
          emptyMessage="No SKUs yet."
        />
      </QueryState>

      <SkusImportDialog open={importOpen} onOpenChange={setImportOpen} />
    </>
  );
}

function SkusImportDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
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
      setPreviewError(err instanceof Error ? err.message : 'Failed to preview CSV');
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
              <Dialog.Title>Import SKU reference CSV</Dialog.Title>
            </Dialog.Header>
            <Dialog.Body>
              <Stack gap={4}>
                <Text fontSize="sm" color="fg.muted">
                  Header row required: <code>sku,name</code>. This <strong>replaces the whole list</strong> — SKUs not in the file
                  are removed.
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

                {diff && counts && (
                  <Stack gap={3}>
                    <HStack>
                      <Badge colorPalette="green">{counts.add} add</Badge>
                      <Badge colorPalette="blue">{counts.change} change</Badge>
                      <Badge colorPalette="gray">{counts.unchanged} unchanged</Badge>
                      <Badge colorPalette="orange">{counts.remove} remove</Badge>
                      <Badge colorPalette="red">{counts.rejected} rejected</Badge>
                    </HStack>
                    <Table.ScrollArea borderWidth="1px" rounded="md" maxH="300px">
                      <Table.Root size="sm">
                        <Table.Header>
                          <Table.Row>
                            <Table.ColumnHeader>Status</Table.ColumnHeader>
                            <Table.ColumnHeader>SKU</Table.ColumnHeader>
                            <Table.ColumnHeader>Detail</Table.ColumnHeader>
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
                                  {row.status}
                                </Badge>
                              </Table.Cell>
                              <Table.Cell>{row.sku}</Table.Cell>
                              <Table.Cell fontSize="xs" color="fg.muted">
                                {row.status === 'change' && `was "${row.previousName}"`}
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
                  Cancel
                </Button>
                <Button
                  disabled={!csvText || !diff}
                  loading={commitImport.isPending}
                  onClick={() => {
                    if (!csvText) return;
                    commitImport.mutate(csvText, { onSuccess: () => onOpenChange(false) });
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
