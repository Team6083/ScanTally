import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, ButtonGroup, CloseButton, Dialog, Field, Input, NativeSelect, Portal, Separator, Stack, Switch, Text } from '@chakra-ui/react';

import { ApiError } from '../../api/client';
import type { OutputCase, RuleError } from '../../../domain/conversion';
import type { ConversionRuleDto, DraftConversionRule } from '../../api/types';
import { useCreateConversionRule, usePatchConversionRule } from '../../hooks/useConversionRules';
import ImpactConfirmDialog from './ImpactConfirmDialog';
import RuleTester from './RuleTester';
import {
  groupRuleErrors,
  invalidRuleErrors,
  isTestCurrent,
  matchingKey,
  needsTest,
  normalizeQty,
  patchFor,
  ruleSetWithDraft,
  type RuleField,
} from './draftRules';

interface Props {
  /** The saved rules in order, and the rule being edited (null to create one). */
  rules: ConversionRuleDto[];
  target: ConversionRuleDto | null;
  onClose: () => void;
}

function FieldErrors({ errors }: { errors: RuleError[] | undefined }) {
  const { t } = useTranslation();
  if (!errors || errors.length === 0) return null;
  return (
    <Stack gap={0}>
      {errors.map((e, i) => (
        <Field.ErrorText key={i}>{t(`console.conversionRules.errors.${e.code}`, { detail: e.detail ?? '' })}</Field.ErrorText>
      ))}
    </Stack>
  );
}

/** Create/edit dialog with the test tool; saving needs a test run after the last change to the matching fields, then an impact review. */
export default function RuleEditorDialog({ rules, target, onClose }: Props) {
  const { t } = useTranslation();
  const [name, setName] = useState(target?.name ?? '');
  const [pattern, setPattern] = useState(target?.pattern ?? '');
  const [caseInsensitive, setCaseInsensitive] = useState(target?.caseInsensitive ?? false);
  const [codeTemplate, setCodeTemplate] = useState(target?.codeTemplate ?? '');
  const [outputCase, setOutputCase] = useState<OutputCase>(target?.outputCase ?? 'none');
  const [qtyTemplate, setQtyTemplate] = useState(target?.qtyTemplate ?? '');
  const [enabled, setEnabled] = useState(target?.enabled ?? true);
  const [tested, setTested] = useState<{ key: string; samples: string[] } | null>(null);
  const [serverErrors, setServerErrors] = useState<RuleError[]>([]);
  const [reviewing, setReviewing] = useState(false);
  const create = useCreateConversionRule();
  const patch = usePatchConversionRule();

  const draft = useMemo<DraftConversionRule>(
    () => ({ id: target?.id, name: name.trim(), pattern, caseInsensitive, codeTemplate, qtyTemplate: normalizeQty(qtyTemplate), outputCase, enabled }),
    [target, name, pattern, caseInsensitive, codeTemplate, qtyTemplate, outputCase, enabled],
  );
  const ruleSet = useMemo(() => ruleSetWithDraft(rules, draft), [rules, draft]);
  const names = useMemo(() => new Map(ruleSet.map((r) => [r.id ?? '', r.name || t('console.conversionRules.editor.untitled')])), [ruleSet, t]);

  const testRequired = needsTest(target, draft);
  const testOk = !testRequired || isTestCurrent(tested, draft);
  const changed = target === null || Object.keys(patchFor(target, draft)).length > 0;
  const complete = name.trim().length > 0 && pattern.length > 0;
  const canSave = complete && changed && testOk;
  const fieldErrors = groupRuleErrors(serverErrors);

  /** Edits clear what the server said about the previous text. */
  const edit = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setServerErrors([]);
  };

  const save = () => {
    const onError = (err: Error) => {
      setReviewing(false);
      if (err instanceof ApiError && err.code === 'invalid_rule') setServerErrors(invalidRuleErrors(err.details));
    };
    const samples = tested?.samples;
    if (target === null) {
      create.mutate(
        { name: name.trim(), pattern, caseInsensitive, codeTemplate, qtyTemplate: draft.qtyTemplate ?? null, outputCase, enabled, testedSamples: samples },
        { onSuccess: onClose, onError },
      );
    } else {
      const body = patchFor(target, draft);
      patch.mutate({ id: target.id, body: testRequired ? { ...body, testedSamples: samples } : body }, { onSuccess: onClose, onError });
    }
  };

  const writeError = create.error ?? patch.error;
  const showWriteError = writeError && !(writeError instanceof ApiError && writeError.code === 'invalid_rule');
  const fieldInvalid = (f: RuleField) => (fieldErrors[f]?.length ?? 0) > 0;

  return (
    <>
      <Dialog.Root open onOpenChange={(d) => !d.open && onClose()} size="xl" scrollBehavior="inside">
        <Portal>
          <Dialog.Backdrop />
          <Dialog.Positioner>
            <Dialog.Content>
              <Dialog.Header>
                <Dialog.Title>{target ? t('console.conversionRules.edit') : t('console.conversionRules.add')}</Dialog.Title>
              </Dialog.Header>
              <Dialog.Body>
                <Stack gap={4}>
                  <Field.Root required>
                    <Field.Label>
                      {t('console.conversionRules.fields.name')} <Field.RequiredIndicator />
                    </Field.Label>
                    <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
                  </Field.Root>
                  <Field.Root required invalid={fieldInvalid('pattern')}>
                    <Field.Label>
                      {t('console.conversionRules.fields.pattern')} <Field.RequiredIndicator />
                    </Field.Label>
                    <Input
                      value={pattern}
                      onChange={(e) => edit(setPattern)(e.target.value)}
                      fontFamily="mono"
                      maxLength={2000}
                      autoCapitalize="off"
                      autoCorrect="off"
                      spellCheck={false}
                    />
                    <Field.HelperText>{t('console.conversionRules.fields.patternHint')}</Field.HelperText>
                    <FieldErrors errors={fieldErrors.pattern} />
                  </Field.Root>
                  <Switch.Root checked={caseInsensitive} onCheckedChange={(d) => edit(setCaseInsensitive)(d.checked)}>
                    <Switch.HiddenInput />
                    <Switch.Control />
                    <Switch.Label>{t('console.conversionRules.fields.caseInsensitive')}</Switch.Label>
                  </Switch.Root>
                  <Field.Root required invalid={fieldInvalid('codeTemplate')}>
                    <Field.Label>
                      {t('console.conversionRules.fields.codeTemplate')} <Field.RequiredIndicator />
                    </Field.Label>
                    <Input
                      value={codeTemplate}
                      onChange={(e) => edit(setCodeTemplate)(e.target.value)}
                      fontFamily="mono"
                      maxLength={200}
                      autoCapitalize="off"
                      autoCorrect="off"
                      spellCheck={false}
                    />
                    <Field.HelperText>{t('console.conversionRules.fields.codeTemplateHint')}</Field.HelperText>
                    <FieldErrors errors={fieldErrors.codeTemplate} />
                  </Field.Root>
                  <Field.Root>
                    <Field.Label>{t('console.conversionRules.fields.outputCase')}</Field.Label>
                    <NativeSelect.Root>
                      <NativeSelect.Field value={outputCase} onChange={(e) => edit(setOutputCase)(e.target.value as OutputCase)}>
                        {(['none', 'upper', 'lower'] as const).map((o) => (
                          <option key={o} value={o}>
                            {t(`console.conversionRules.fields.outputCaseOptions.${o}`)}
                          </option>
                        ))}
                      </NativeSelect.Field>
                      <NativeSelect.Indicator />
                    </NativeSelect.Root>
                    <Field.HelperText>{t('console.conversionRules.fields.outputCaseHint')}</Field.HelperText>
                  </Field.Root>
                  <Field.Root invalid={fieldInvalid('qtyTemplate')}>
                    <Field.Label>{t('console.conversionRules.fields.qtyTemplate')}</Field.Label>
                    <Input
                      value={qtyTemplate}
                      onChange={(e) => edit(setQtyTemplate)(e.target.value)}
                      fontFamily="mono"
                      maxLength={200}
                      autoCapitalize="off"
                      autoCorrect="off"
                      spellCheck={false}
                    />
                    <Field.HelperText>{t('console.conversionRules.fields.qtyTemplateHint')}</Field.HelperText>
                    <FieldErrors errors={fieldErrors.qtyTemplate} />
                  </Field.Root>
                  <Switch.Root checked={enabled} onCheckedChange={(d) => setEnabled(d.checked)}>
                    <Switch.HiddenInput />
                    <Switch.Control />
                    <Switch.Label>{t('console.conversionRules.fields.enabled')}</Switch.Label>
                  </Switch.Root>

                  <Separator />
                  <Text fontWeight="medium">{t('console.conversionRules.tester.heading')}</Text>
                  <Text fontSize="sm" color="fg.muted">
                    {t('console.conversionRules.tester.description')}
                  </Text>
                  <RuleTester
                    rules={ruleSet}
                    names={names}
                    contextKey={matchingKey(draft)}
                    onRun={() => setServerErrors([])}
                    onTested={(samples, key) => key !== undefined && setTested({ key, samples })}
                    onInvalidRule={setServerErrors}
                  />
                  {testRequired && !testOk && (
                    <Text fontSize="sm" color="fg.muted">
                      {t('console.conversionRules.editor.saveHint')}
                    </Text>
                  )}
                  {showWriteError && <Text color="fg.error">{writeError.message}</Text>}
                </Stack>
              </Dialog.Body>
              <Dialog.Footer>
                <ButtonGroup size="sm">
                  <Button variant="outline" onClick={onClose}>
                    {t('common.cancel')}
                  </Button>
                  <Button disabled={!canSave} onClick={() => setReviewing(true)}>
                    {t('console.conversionRules.editor.save')}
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
        rules={reviewing ? ruleSet : null}
        title={target ? t('console.conversionRules.confirm.editTitle') : t('console.conversionRules.confirm.createTitle')}
        confirmLabel={target ? t('console.conversionRules.impact.confirmEdit') : t('console.conversionRules.impact.confirmCreate')}
        isLoading={create.isPending || patch.isPending}
        error={reviewing && showWriteError ? writeError : undefined}
        onConfirm={save}
        onCancel={() => setReviewing(false)}
      />
    </>
  );
}
