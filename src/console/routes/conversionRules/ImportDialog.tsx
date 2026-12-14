import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Badge, Button, ButtonGroup, CloseButton, Code, Dialog, Portal, Stack, Table, Text } from '@chakra-ui/react';

import { previewConversionImport } from '../../api/conversionRules';
import type { ConversionImportPreview, ConversionRuleImportBody, DraftConversionRule } from '../../api/types';
import { useCommitConversionImport } from '../../hooks/useConversionRules';
import i18next from '../../i18n';
import ImpactConfirmDialog from './ImpactConfirmDialog';

/** The export file shape, checked just enough to send it; the API validates every field. */
function parseImportFile(text: string): ConversionRuleImportBody | null {
  try {
    const data: unknown = JSON.parse(text);
    if (typeof data === 'object' && data !== null && (data as { version?: unknown }).version === 1 && Array.isArray((data as { rules?: unknown }).rules)) {
      return data as ConversionRuleImportBody;
    }
  } catch {
    // not JSON
  }
  return null;
}

const asDrafts = (preview: ConversionImportPreview): DraftConversionRule[] =>
  preview.rules.map((r) => ({
    id: `import-${r.index}`,
    name: r.name,
    pattern: r.pattern,
    caseInsensitive: r.caseInsensitive,
    codeTemplate: r.codeTemplate,
    qtyTemplate: r.qtyTemplate === '' ? null : r.qtyTemplate,
    outputCase: r.outputCase,
    enabled: r.enabled,
  }));

/** File pick, dry-run preview with per-rule errors, impact review, then the real import (which replaces every rule). */
export default function ImportDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { t } = useTranslation();
  const fileRef = useRef<HTMLInputElement>(null);
  const [body, setBody] = useState<ConversionRuleImportBody | null>(null);
  const [preview, setPreview] = useState<ConversionImportPreview | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const commit = useCommitConversionImport();

  const reset = () => {
    setBody(null);
    setPreview(null);
    setFileError(null);
    setReviewing(false);
    commit.reset();
    if (fileRef.current) fileRef.current.value = '';
  };

  async function handleFile(file: File) {
    setPreview(null);
    setBody(null);
    setFileError(null);
    let parsed: ConversionRuleImportBody | null;
    try {
      parsed = parseImportFile(await file.text());
    } catch {
      setFileError(t('console.conversionRules.import.readFailed'));
      return;
    }
    if (!parsed) {
      setFileError(t('console.conversionRules.import.invalidFile'));
      return;
    }
    setBody(parsed);
    setPreviewing(true);
    try {
      setPreview(await previewConversionImport(parsed));
    } catch (err) {
      setFileError(err instanceof Error ? err.message : i18next.t('console.errors.previewFailed'));
    } finally {
      setPreviewing(false);
    }
  }

  const close = () => {
    onOpenChange(false);
    reset();
  };

  return (
    <>
      <Dialog.Root open={open} onOpenChange={(d) => (d.open ? onOpenChange(true) : close())} size="xl" scrollBehavior="inside">
        <Portal>
          <Dialog.Backdrop />
          <Dialog.Positioner>
            <Dialog.Content>
              <Dialog.Header>
                <Dialog.Title>{t('console.conversionRules.import.title')}</Dialog.Title>
              </Dialog.Header>
              <Dialog.Body>
                <Stack gap={4}>
                  <Text fontSize="sm" color="fg.muted">
                    {t('console.conversionRules.import.description')}
                  </Text>
                  <input
                    ref={fileRef}
                    type="file"
                    accept=".json,application/json"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) void handleFile(file);
                    }}
                  />
                  {previewing && <Text fontSize="sm">{t('console.csv.previewing')}</Text>}
                  {fileError && <Text color="fg.error">{fileError}</Text>}
                  {preview && (
                    <Stack gap={3}>
                      <Text>{t('console.conversionRules.import.counts', preview.counts)}</Text>
                      <Table.ScrollArea borderWidth="1px" rounded="md" maxH="320px">
                        <Table.Root size="sm" stickyHeader>
                          <Table.Header>
                            <Table.Row>
                              <Table.ColumnHeader>{t('console.fields.row')}</Table.ColumnHeader>
                              <Table.ColumnHeader>{t('console.conversionRules.columns.name')}</Table.ColumnHeader>
                              <Table.ColumnHeader>{t('console.conversionRules.columns.pattern')}</Table.ColumnHeader>
                              <Table.ColumnHeader>{t('console.fields.status')}</Table.ColumnHeader>
                            </Table.Row>
                          </Table.Header>
                          <Table.Body>
                            {preview.rules.map((r) => (
                              <Table.Row key={r.index}>
                                <Table.Cell>{r.index + 1}</Table.Cell>
                                <Table.Cell>{r.name}</Table.Cell>
                                <Table.Cell>
                                  <Code wordBreak="break-all">{r.pattern}</Code>
                                </Table.Cell>
                                <Table.Cell>
                                  {r.errors.length === 0 ? (
                                    <Badge colorPalette="green">{t('console.conversionRules.import.ok')}</Badge>
                                  ) : (
                                    <Stack gap={0}>
                                      {r.errors.map((e, i) => (
                                        <Text key={i} fontSize="xs" color="fg.error">
                                          {t(`console.conversionRules.errors.${e.code}`, { detail: e.detail ?? '' })}
                                        </Text>
                                      ))}
                                    </Stack>
                                  )}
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
                  <Button variant="outline" onClick={close}>
                    {t('common.cancel')}
                  </Button>
                  <Button disabled={!preview?.valid} onClick={() => setReviewing(true)}>
                    {t('console.conversionRules.import.review')}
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

      <ImpactConfirmDialog
        rules={reviewing && preview ? asDrafts(preview) : null}
        title={t('console.conversionRules.confirm.importTitle')}
        description={t('console.conversionRules.confirm.importDescription')}
        confirmLabel={t('console.conversionRules.impact.confirmImport')}
        destructive
        isLoading={commit.isPending}
        error={commit.error ?? undefined}
        onConfirm={() => body && commit.mutate(body, { onSuccess: close })}
        onCancel={() => setReviewing(false)}
      />
    </>
  );
}
