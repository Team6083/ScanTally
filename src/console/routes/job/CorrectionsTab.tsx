import { useState } from 'react';
import { Box, Button, Field, Heading, HStack, Input, Stack, Tabs, Text, Textarea } from '@chakra-ui/react';
import { useJobContext } from './useJobContext';
import { useApplyCorrection, useRefreezeJob } from '../../hooks/useJobs';

export default function CorrectionsTab() {
  const { job, session } = useJobContext();

  if (job.status !== 'closed') {
    return <Text color="fg.muted">Corrections are only available on closed jobs.</Text>;
  }
  if (!session?.isAdmin) {
    return <Text color="fg.muted">Corrections require the admin role.</Text>;
  }

  return <CorrectionsForm jobId={job.id} />;
}

function CorrectionsForm({ jobId }: { jobId: string }) {
  const applyCorrection = useApplyCorrection(jobId);
  const refreeze = useRefreezeJob(jobId);

  const [kind, setKind] = useState<'correction' | 'void'>('correction');
  const [barcode, setBarcode] = useState('');
  const [quantity, setQuantity] = useState('');
  const [eventId, setEventId] = useState('');
  const [reason, setReason] = useState('');

  const reset = () => {
    setBarcode('');
    setQuantity('');
    setEventId('');
    setReason('');
  };

  const canSubmit =
    reason.trim().length > 0 &&
    (kind === 'correction'
      ? barcode.trim().length > 0 && quantity.trim().length > 0 && Number(quantity) !== 0
      : eventId.trim().length > 0);

  return (
    <Stack gap={8} maxW="lg">
      <Box>
        <Heading size="sm" mb={3}>
          Add a correction or void
        </Heading>

        <Tabs.Root value={kind} onValueChange={(d) => setKind(d.value as 'correction' | 'void')} mb={4}>
          <Tabs.List>
            <Tabs.Trigger value="correction">Correction</Tabs.Trigger>
            <Tabs.Trigger value="void">Void an event</Tabs.Trigger>
          </Tabs.List>
        </Tabs.Root>

        <Stack gap={3}>
          {kind === 'correction' ? (
            <>
              <Field.Root required>
                <Field.Label>
                  Barcode <Field.RequiredIndicator />
                </Field.Label>
                <Input value={barcode} onChange={(e) => setBarcode(e.target.value)} />
              </Field.Root>
              <Field.Root required>
                <Field.Label>
                  Signed quantity <Field.RequiredIndicator />
                </Field.Label>
                <Input
                  type="number"
                  placeholder="e.g. 5 or -3"
                  value={quantity}
                  onChange={(e) => setQuantity(e.target.value)}
                />
              </Field.Root>
            </>
          ) : (
            <Field.Root required>
              <Field.Label>
                Event ID to void <Field.RequiredIndicator />
              </Field.Label>
              <Input value={eventId} onChange={(e) => setEventId(e.target.value)} placeholder="From the Events tab" />
            </Field.Root>
          )}

          <Field.Root required>
            <Field.Label>
              Reason <Field.RequiredIndicator />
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
                    ? { kind: 'correction', barcode: barcode.trim(), quantity: Number(quantity), reason: reason.trim() }
                    : { kind: 'void', eventId: eventId.trim(), reason: reason.trim() },
                  { onSuccess: reset },
                )
              }
            >
              Apply
            </Button>
          </HStack>
        </Stack>
      </Box>

      <Box>
        <Heading size="sm" mb={2}>
          Re-freeze
        </Heading>
        <Text fontSize="sm" color="fg.muted" mb={3}>
          Recomputes the frozen result from current barcode mappings and SKU references.
        </Text>
        <Button size="sm" variant="outline" loading={refreeze.isPending} onClick={() => refreeze.mutate()}>
          Re-freeze
        </Button>
      </Box>
    </Stack>
  );
}
