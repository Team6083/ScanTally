import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button, Field, HStack, Input, Stack, Tabs, Text, Textarea } from '@chakra-ui/react';
import { TitleBar } from '@team6083/ui';

import { useApplyCorrection, useRefreezeJob } from '../../hooks/useJobs';
import { useJobContext } from './useJobContext';

export default function CorrectionsTab() {
  const { t } = useTranslation();
  const { job, session } = useJobContext();

  if (job.status !== 'closed') {
    return <Text color="fg.muted">{t('console.corrections.closedOnly')}</Text>;
  }
  if (!session?.isAdmin) {
    return <Text color="fg.muted">{t('console.corrections.adminOnly')}</Text>;
  }

  return <CorrectionsForm jobId={job.id} needsLocation={job.locationSwitching} />;
}

function CorrectionsForm({ jobId, needsLocation }: { jobId: string; needsLocation: boolean }) {
  const { t } = useTranslation();
  const applyCorrection = useApplyCorrection(jobId);
  const refreeze = useRefreezeJob(jobId);

  const [kind, setKind] = useState<'correction' | 'void'>('correction');
  const [barcode, setBarcode] = useState('');
  const [quantity, setQuantity] = useState('');
  const [location, setLocation] = useState('');
  const [eventId, setEventId] = useState('');
  const [reason, setReason] = useState('');

  const reset = () => {
    setBarcode('');
    setQuantity('');
    setLocation('');
    setEventId('');
    setReason('');
  };

  const canSubmit =
    reason.trim().length > 0 &&
    (kind === 'correction'
      ? barcode.trim().length > 0 && quantity.trim().length > 0 && Number(quantity) !== 0 && (!needsLocation || location.trim().length > 0)
      : eventId.trim().length > 0);

  return (<>
    <Stack gap={2}>
      <TitleBar title={t('console.corrections.heading')} level={3} />

      <Tabs.Root value={kind} onValueChange={(d) => setKind(d.value as 'correction' | 'void')} mb={4}>
        <Tabs.List>
          <Tabs.Trigger value="correction">{t('console.corrections.tabCorrection')}</Tabs.Trigger>
          <Tabs.Trigger value="void">{t('console.corrections.tabVoid')}</Tabs.Trigger>
        </Tabs.List>
      </Tabs.Root>

      <Stack gap={3}>
        {kind === 'correction' ? (
          <>
            <Field.Root required>
              <Field.Label>
                {t('console.fields.barcode')} <Field.RequiredIndicator />
              </Field.Label>
              <Input value={barcode} onChange={(e) => setBarcode(e.target.value)} />
            </Field.Root>
            {needsLocation && (
              <Field.Root required>
                <Field.Label>
                  {t('console.corrections.location')} <Field.RequiredIndicator />
                </Field.Label>
                <Input value={location} onChange={(e) => setLocation(e.target.value)} />
              </Field.Root>
            )}
            <Field.Root required>
              <Field.Label>
                {t('console.corrections.signedQuantity')} <Field.RequiredIndicator />
              </Field.Label>
              <Input
                type="number"
                placeholder={t('console.corrections.signedQuantityPlaceholder')}
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
              />
            </Field.Root>
          </>
        ) : (
          <Field.Root required>
            <Field.Label>
              {t('console.corrections.eventIdToVoid')} <Field.RequiredIndicator />
            </Field.Label>
            <Input value={eventId} onChange={(e) => setEventId(e.target.value)} placeholder={t('console.corrections.eventIdPlaceholder')} />
          </Field.Root>
        )}

        <Field.Root required>
          <Field.Label>
            {t('console.fields.reason')} <Field.RequiredIndicator />
          </Field.Label>
          <Textarea value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field.Root>

        {applyCorrection.error && (
          <Field.Root invalid>
            <Field.ErrorText>{(applyCorrection.error as Error).message}</Field.ErrorText>
          </Field.Root>
        )}

        <HStack>
          <Button
            size="sm"
            loading={applyCorrection.isPending}
            disabled={!canSubmit}
            onClick={() =>
              applyCorrection.mutate(
                kind === 'correction'
                  ? {
                      kind: 'correction',
                      barcode: barcode.trim(),
                      quantity: Number(quantity),
                      location: needsLocation ? location.trim() : undefined,
                      reason: reason.trim(),
                    }
                  : { kind: 'void', eventId: eventId.trim(), reason: reason.trim() },
                { onSuccess: reset },
              )
            }
          >
            {t('console.corrections.apply')}
          </Button>
        </HStack>
      </Stack>
    </Stack >

    <Stack gap={2}>
      <TitleBar
        title={t('console.corrections.refreezeHeading')}
        level={3}
        description={t('console.corrections.refreezeDescription')}
      />

      <HStack>
        <Button size="sm" variant="outline" loading={refreeze.isPending} onClick={() => refreeze.mutate()}>
          {t('console.corrections.refreeze')}
        </Button>
      </HStack>
    </Stack>
  </>);
}
