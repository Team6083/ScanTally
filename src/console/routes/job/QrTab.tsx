import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button, Center, Clipboard, Code, HStack, Icon, Stack, Text } from '@chakra-ui/react';
import { QRCodeSVG } from 'qrcode.react';
import { LuRefreshCw } from 'react-icons/lu';
import ConfirmDialog from '../../components/ConfirmDialog';
import { QueryState } from '../../components/QueryState';
import { useJobContext } from './useJobContext';
import { useRegenerateToken } from '../../hooks/useJobs';
import { getJobQr } from '../../api/jobs';

export default function QrTab() {
  const { job } = useJobContext();
  const { data, isLoading, error } = useQuery({ queryKey: ['job', job.id, 'qr'], queryFn: () => getJobQr(job.id) });
  const [confirmOpen, setConfirmOpen] = useState(false);
  const regenerate = useRegenerateToken(job.id);

  return (
    <QueryState isLoading={isLoading} error={error}>
      {data && (
        <Stack gap={5} align="flex-start">
          <Center bg="white" p={4} rounded="md" borderWidth="1px">
            <QRCodeSVG value={data.joinUrl} size={220} />
          </Center>

          <HStack>
            <Clipboard.Root value={data.joinUrl}>
              <Code px={2} py={1} fontSize="sm">
                {data.joinUrl}
              </Code>
              <Clipboard.Trigger asChild>
                <Button size="xs" variant="outline" ml={2}>
                  <Clipboard.Indicator />
                  Copy
                </Button>
              </Clipboard.Trigger>
            </Clipboard.Root>
          </HStack>

          <Text fontSize="sm" color="fg.muted">
            Scanning devices use this URL to join. Regenerating invalidates the old link and disconnects every device.
          </Text>

          {(job.status === 'open' || job.status === 'paused') && (
            <Button size="sm" variant="outline" colorPalette="orange" onClick={() => setConfirmOpen(true)}>
              <Icon>
                <LuRefreshCw />
              </Icon>
              Regenerate link
            </Button>
          )}

          <ConfirmDialog
            open={confirmOpen}
            onOpenChange={setConfirmOpen}
            title="Regenerate join link?"
            description="All currently connected scanner devices will be disconnected and must rejoin with the new QR code."
            confirmLabel="Regenerate"
            destructive
            isLoading={regenerate.isPending}
            onConfirm={() =>
              regenerate.mutate(undefined, {
                onSuccess: () => setConfirmOpen(false),
              })
            }
          />
        </Stack>
      )}
    </QueryState>
  );
}
