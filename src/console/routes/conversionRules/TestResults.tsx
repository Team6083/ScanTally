import { useTranslation } from 'react-i18next';
import { Badge, Code, Stack, Table, Text } from '@chakra-ui/react';

import type { ConversionOutcome, ConversionTestResult } from '../../api/types';

/** Name of a rule by the id the API reports (saved id or the draft's label); the id itself when unknown. */
export type RuleNames = ReadonlyMap<string, string>;

const nameOf = (names: RuleNames, id: string) => names.get(id) ?? id;

function Outcome({ outcome }: { outcome: ConversionOutcome }) {
  const { t } = useTranslation();
  if (outcome.sku !== null) {
    return (
      <Text as="span">
        {outcome.sku}{' '}
        {outcome.source && (
          <Badge size="xs" colorPalette="gray">
            {t(`console.summary.source.${outcome.source}`)}
          </Badge>
        )}
      </Text>
    );
  }
  return <Badge colorPalette="orange">{outcome.unknownReason ? t(`console.summary.unknownReason.${outcome.unknownReason}`) : '—'}</Badge>;
}

function Warnings({ outcome }: { outcome: ConversionOutcome }) {
  const { t } = useTranslation();
  return (
    <>
      {outcome.warnings.map((w) => (
        <Badge key={w} colorPalette="red" title={t('console.summary.invalidMultiplierHint')}>
          {t('console.summary.invalidMultiplier')}
        </Badge>
      ))}
    </>
  );
}

function CodeCell({ outcome }: { outcome: ConversionOutcome }) {
  const { t } = useTranslation();
  return outcome.convertedCode === '' ? <Text color="fg.muted">{t('console.conversionRules.tester.emptyCode')}</Text> : <Code>{outcome.convertedCode}</Code>;
}

/** Per-sample test results: matched rule, converted code, multiplier, resolution, EAN-mode difference and shadowed rules. */
export default function TestResults({ results, names }: { results: ConversionTestResult[]; names: RuleNames }) {
  const { t } = useTranslation();
  return (
    <Table.ScrollArea borderWidth="1px" rounded="md" maxH="360px">
      <Table.Root size="sm" stickyHeader>
        <Table.Header>
          <Table.Row>
            <Table.ColumnHeader>{t('console.conversionRules.tester.columns.sample')}</Table.ColumnHeader>
            <Table.ColumnHeader>{t('console.conversionRules.tester.columns.rule')}</Table.ColumnHeader>
            <Table.ColumnHeader>{t('console.conversionRules.tester.columns.convertedCode')}</Table.ColumnHeader>
            <Table.ColumnHeader>{t('console.conversionRules.tester.columns.multiplier')}</Table.ColumnHeader>
            <Table.ColumnHeader>{t('console.conversionRules.tester.columns.outcome')}</Table.ColumnHeader>
            <Table.ColumnHeader>{t('console.conversionRules.tester.columns.notes')}</Table.ColumnHeader>
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {results.map((r, i) => (
            <Table.Row key={i}>
              <Table.Cell>
                <Code>{r.input}</Code>
              </Table.Cell>
              {r.result === null ? (
                <Table.Cell colSpan={5} color="fg.error">
                  {t('console.conversionRules.tester.invalidSample', {
                    reason: r.error ? t(`console.conversionRules.tester.invalidReason.${r.error}`) : '',
                  })}
                </Table.Cell>
              ) : (
                <>
                  <Table.Cell>
                    {r.result.ruleId ? nameOf(names, r.result.ruleId) : <Text color="fg.muted">{t('console.conversionRules.tester.noRule')}</Text>}
                  </Table.Cell>
                  <Table.Cell>
                    <CodeCell outcome={r.result} />
                  </Table.Cell>
                  <Table.Cell>×{r.result.multiplier}</Table.Cell>
                  <Table.Cell>
                    <Stack gap={1}>
                      <Outcome outcome={r.result} />
                      {r.eanResult && (
                        <Text fontSize="xs" color="fg.muted">
                          {t('console.conversionRules.tester.eanMode')} <Code>{r.eanResult.convertedCode}</Code> ×{r.eanResult.multiplier}{' '}
                          <Outcome outcome={r.eanResult} />
                        </Text>
                      )}
                    </Stack>
                  </Table.Cell>
                  <Table.Cell>
                    <Stack gap={1} align="flex-start">
                      <Warnings outcome={r.result} />
                      {r.shadowed.length > 0 && (
                        <Text fontSize="xs" color="fg.muted">
                          {t('console.conversionRules.tester.shadowed', {
                            rules: r.shadowed.map((s) => nameOf(names, s.ruleId)).join(', '),
                            winner: nameOf(names, r.shadowed[0]!.shadowedBy),
                          })}
                        </Text>
                      )}
                    </Stack>
                  </Table.Cell>
                </>
              )}
            </Table.Row>
          ))}
        </Table.Body>
      </Table.Root>
    </Table.ScrollArea>
  );
}
