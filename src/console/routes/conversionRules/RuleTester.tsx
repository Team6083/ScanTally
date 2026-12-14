import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Field, Stack, Text, Textarea } from '@chakra-ui/react';

import { ApiError } from '../../api/client';
import type { RuleError } from '../../../domain/conversion';
import type { ConversionTestResult, DraftConversionRule } from '../../api/types';
import { useTestConversionRules } from '../../hooks/useConversionRules';
import { invalidRuleErrors, parseSamples, testedSamplesOf } from './draftRules';
import TestResults, { type RuleNames } from './TestResults';

export interface RuleTesterProps {
  /** The would-be rule set to test against; omitted to test the saved rules. */
  rules?: DraftConversionRule[];
  names: RuleNames;
  /**
   * Identity of what is being tested (the editor's matching key): the results are marked stale when it
   * changes, and `onTested` reports the key the test ran with, not the one current when it finished.
   */
  contextKey?: string;
  /** A test finished: the samples it tried (valid ones) and the context key it ran with. */
  onTested?: (samples: string[], contextKey: string | undefined) => void;
  /** The API rejected the draft rules (400 invalid_rule). */
  onInvalidRule?: (errors: RuleError[]) => void;
  onRun?: () => void;
}

/** Textarea of sample barcodes plus a "Run test" button and the results table. */
export default function RuleTester({ rules, names, contextKey, onTested, onInvalidRule, onRun }: RuleTesterProps) {
  const { t } = useTranslation();
  const [text, setText] = useState('');
  const [results, setResults] = useState<{ rows: ConversionTestResult[]; contextKey: string | undefined; names: RuleNames } | null>(null);
  const test = useTestConversionRules();
  const samples = parseSamples(text);

  const run = () => {
    const ranWith = contextKey;
    onRun?.();
    test.mutate(
      { samples, rules },
      {
        onSuccess: (res) => {
          setResults({ rows: res.results, contextKey: ranWith, names });
          onTested?.(testedSamplesOf(res.results), ranWith);
        },
        onError: (err) => {
          if (err instanceof ApiError && err.code === 'invalid_rule') onInvalidRule?.(invalidRuleErrors(err.details));
        },
      },
    );
  };

  const invalidRule = test.error instanceof ApiError && test.error.code === 'invalid_rule' && onInvalidRule !== undefined;

  return (
    <Stack gap={3}>
      <Field.Root>
        <Field.Label>{t('console.conversionRules.tester.samples')}</Field.Label>
        <Textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={4}
          fontFamily="mono"
          fontSize="sm"
          placeholder={t('console.conversionRules.tester.placeholder')}
        />
      </Field.Root>
      <Button size="sm" alignSelf="flex-start" loading={test.isPending} disabled={samples.length === 0} onClick={run}>
        {t('console.conversionRules.tester.run')}
      </Button>
      {/* invalid_rule is shown next to the editor's fields instead. */}
      {test.error && !invalidRule && (
        <Text color="fg.error" fontSize="sm">
          {test.error.message}
        </Text>
      )}
      {results && results.contextKey !== contextKey && (
        <Text fontSize="sm" color="fg.warning">
          {t('console.conversionRules.tester.stale')}
        </Text>
      )}
      {results && <TestResults results={results.rows} names={results.names} />}
    </Stack>
  );
}
