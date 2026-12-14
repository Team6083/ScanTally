import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, ButtonGroup, CloseButton, Code, Dialog, HStack, Portal, Stack, Table, Text } from '@chakra-ui/react';

import type { ConversionImpactResponse, DraftConversionRule } from '../../api/types';
import { ErrorState, LoadingState } from '../../components/QueryState';
import { useConversionImpact } from '../../hooks/useConversionRules';
import { changedFields } from './draftRules';

function Value({ field, value }: { field: string; value: string | null }) {
  const { t } = useTranslation();
  if (value === null || (field === 'convertedCode' && value === '')) return <Text as="span" color="fg.muted">{field === 'sku' ? t('console.conversionRules.impact.unknown') : t('console.conversionRules.tester.emptyCode')}</Text>;
  return <Code>{value}</Code>;
}

export function ImpactReport({ report }: { report: ConversionImpactResponse }) {
  const { t } = useTranslation();
  if (report.barcodesAffected === 0) return <Text>{t('console.conversionRules.impact.none')}</Text>;
  return (
    <Stack gap={2}>
      <Text>{t('console.conversionRules.impact.summary', { jobs: report.jobsAffected, barcodes: report.barcodesAffected })}</Text>
      {report.barcodesAffected > report.changes.length && (
        <Text fontSize="sm" color="fg.muted">
          {t('console.conversionRules.impact.showingFirst', { count: report.changes.length })}
        </Text>
      )}
      <Table.ScrollArea borderWidth="1px" rounded="md" maxH="320px">
        <Table.Root size="sm" stickyHeader>
          <Table.Header>
            <Table.Row>
              <Table.ColumnHeader>{t('console.conversionRules.impact.columns.job')}</Table.ColumnHeader>
              <Table.ColumnHeader>{t('console.conversionRules.impact.columns.barcode')}</Table.ColumnHeader>
              <Table.ColumnHeader>{t('console.conversionRules.impact.columns.change')}</Table.ColumnHeader>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {report.changes.map((c, i) => (
              <Table.Row key={`${c.jobId}:${c.barcode}:${i}`}>
                <Table.Cell>{c.jobName}</Table.Cell>
                <Table.Cell>
                  <Code>{c.barcode}</Code>
                </Table.Cell>
                <Table.Cell>
                  <Stack gap={0}>
                    {changedFields(c).map((f) => (
                      <Text key={f.field} fontSize="sm">
                        {t(`console.conversionRules.impact.field.${f.field}`)}: <Value field={f.field} value={f.before} /> → <Value field={f.field} value={f.after} />
                      </Text>
                    ))}
                  </Stack>
                </Table.Cell>
              </Table.Row>
            ))}
          </Table.Body>
        </Table.Root>
      </Table.ScrollArea>
    </Stack>
  );
}

export interface ImpactConfirmDialogProps {
  /** The rule set the change would produce; null keeps the dialog closed. */
  rules: DraftConversionRule[] | null;
  title: string;
  description?: ReactNode;
  confirmLabel: string;
  destructive?: boolean;
  isLoading?: boolean;
  /** Error of the write the confirmation triggers. */
  error?: unknown;
  onConfirm: () => void;
  onCancel: () => void;
}

/** Shows what a rule change would do to the unfinished jobs and asks the admin to confirm it. */
export default function ImpactConfirmDialog(props: ImpactConfirmDialogProps) {
  const { rules, title, description, confirmLabel, destructive, isLoading, error, onConfirm, onCancel } = props;
  const { t } = useTranslation();
  const impact = useConversionImpact(rules);

  return (
    <Dialog.Root open={rules !== null} onOpenChange={(d) => !d.open && onCancel()} size="lg" scrollBehavior="inside">
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner>
          <Dialog.Content>
            <Dialog.Header>
              <Dialog.Title>{title}</Dialog.Title>
            </Dialog.Header>
            <Dialog.Body>
              <Stack gap={3}>
                {description && <Text color="fg.muted">{description}</Text>}
                <Text fontWeight="medium">{t('console.conversionRules.impact.title')}</Text>
                {impact.isLoading && <LoadingState />}
                {impact.error && <ErrorState error={impact.error} />}
                {impact.data && <ImpactReport report={impact.data} />}
                {error !== undefined && error !== null && <ErrorState error={error} />}
              </Stack>
            </Dialog.Body>
            <Dialog.Footer>
              <HStack>
                <ButtonGroup size="sm">
                  <Button variant="outline" onClick={onCancel}>
                    {t('common.cancel')}
                  </Button>
                  <Button colorPalette={destructive ? 'red' : 'blue'} disabled={!impact.data} loading={isLoading} onClick={onConfirm}>
                    {confirmLabel}
                  </Button>
                </ButtonGroup>
              </HStack>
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
