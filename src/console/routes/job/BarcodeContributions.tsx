import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Badge, Code, HStack, Stack, Text } from '@chakra-ui/react';

import type { SummaryBarcode } from '../../../domain/aggregation';
import { useConversionRulesList } from '../../hooks/useConversionRules';

const SOURCE_COLOR: Record<string, string> = {
  job_mapping: 'purple',
  global_mapping: 'blue',
  sku_ref: 'gray',
};

/** Resolves a rule id from a summary or event to its current name; ids of deleted rules (frozen results) get a placeholder. */
export function useRuleLabel(): (ruleId: string | null) => string | null {
  const { t } = useTranslation();
  const { data } = useConversionRulesList();
  const names = useMemo(() => new Map((data?.rules ?? []).map((r) => [r.id, r.name])), [data]);
  // While the list is loading every id would look deleted, so fall back to the neutral placeholder only once it is known.
  return (ruleId) => (ruleId === null ? null : (names.get(ruleId) ?? (data ? t('console.summary.ruleDeleted') : '…')));
}

export function RuleBadge({ ruleId }: { ruleId: string | null }) {
  const { t } = useTranslation();
  const label = useRuleLabel()(ruleId);
  return label === null ? (
    <Text as="span" color="fg.muted" fontSize="xs">
      {t('console.summary.noRule')}
    </Text>
  ) : (
    <Badge size="xs" colorPalette="teal">
      {label}
    </Badge>
  );
}

export function WarningBadges({ warnings }: { warnings: readonly string[] }) {
  const { t } = useTranslation();
  return (
    <>
      {warnings.map((w) => (
        <Badge key={w} size="xs" colorPalette="red" title={t('console.summary.invalidMultiplierHint')}>
          {t('console.summary.invalidMultiplier')}
        </Badge>
      ))}
    </>
  );
}

/**
 * How each raw barcode of a summary line was converted: converted code, matched rule, multiplier,
 * the quantity it contributes and (with `withRaw`) the raw barcode and the layer that resolved it.
 * `showCode` off leaves the converted code to a column of its own.
 */
export function BarcodeContributions({ barcodes, withRaw = false, showCode = true }: { barcodes: SummaryBarcode[]; withRaw?: boolean; showCode?: boolean }) {
  const { t } = useTranslation();
  return (
    <Stack gap={1}>
      {barcodes.map((b) => (
        <HStack key={b.barcode} gap={2} wrap="wrap">
          {withRaw && (
            <Text fontSize="xs" color="fg.muted">
              {b.barcode}
            </Text>
          )}
          {showCode && b.convertedCode !== b.barcode && (
            <Text fontSize="xs">
              → {b.convertedCode === '' ? <Text as="span" color="fg.muted">{t('console.summary.noConvertedCode')}</Text> : <Code>{b.convertedCode}</Code>}
            </Text>
          )}
          {b.ruleId !== null && <RuleBadge ruleId={b.ruleId} />}
          {(b.multiplier !== 1 || b.warnings.length > 0) && (
            <Text fontSize="xs">
              ×{b.multiplier}
              {b.effectiveQuantity !== null && ` = ${b.effectiveQuantity}`}
            </Text>
          )}
          <WarningBadges warnings={b.warnings} />
          {withRaw && b.source && (
            <Badge size="xs" colorPalette={SOURCE_COLOR[b.source]}>
              {t(`console.summary.source.${b.source}`)}
            </Badge>
          )}
        </HStack>
      ))}
    </Stack>
  );
}
