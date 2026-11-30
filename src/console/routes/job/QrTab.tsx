import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button, Clipboard, Code, Flex, HStack, Icon, QrCode, Stack } from '@chakra-ui/react';
import { TitleBar } from '@team6083/ui';
import { LuRefreshCw } from 'react-icons/lu';

import { getJobQr } from '../../api/jobs';
import ConfirmDialog from '../../components/ConfirmDialog';
import { QueryState } from '../../components/QueryState';
import { useRegenerateToken } from '../../hooks/useJobs';
import { useJobContext } from './useJobContext';

export default function QrTab() {
  const { t } = useTranslation();
  const { job } = useJobContext();
  const { data, isLoading, error } = useQuery({ queryKey: ['job', job.id, 'qr'], queryFn: () => getJobQr(job.id) });
  const [confirmOpen, setConfirmOpen] = useState(false);
  const regenerate = useRegenerateToken(job.id);

  return (
    <QueryState isLoading={isLoading} error={error} hasData={data !== undefined}>
      {data && (
        <>
          <Flex gap={4} flexDir={{ base: 'column', md: 'row' }} align={{ base: 'center', md: 'flex-start' }} mx={2}>
            <QrCode.Root value={data.joinUrl} size="xl" flexShrink={0}>
              <QrCode.Frame
                p={2}
                bg={{ _dark: "bg.inverted" }}
                borderRadius="sm"
                borderWidth={1}
                borderColor={{ _dark: "bg.inverted" }}
                boxShadow="xs"
              >
                <QrCode.Pattern color={{ _dark: "fg.inverted" }} />
              </QrCode.Frame>
            </QrCode.Root>

            <Stack gap={2} minW={0} w={{ base: 'full', md: 'auto' }} flex={{ md: 1 }}>
              <TitleBar
                title={t('console.qr.title')}
                level={3}
                description={t('console.qr.description')}
              />

              <HStack minW={0}>
                <Code
                  flex={1}
                  fontSize="sm"
                  whiteSpace="nowrap"
                  overflowX="auto"
                  minW={0}
                  scrollbarWidth="none"
                  css={{ '&::-webkit-scrollbar': { display: 'none' } }}
                >
                  {data.joinUrl}
                </Code>

                <Clipboard.Root value={data.joinUrl} flexShrink={0}>
                  <Clipboard.Trigger asChild>
                    <Button size="xs" variant="outline" whiteSpace="nowrap">
                      <Clipboard.Indicator />
                      {t('console.qr.copy')}
                    </Button>
                  </Clipboard.Trigger>
                </Clipboard.Root>
              </HStack>

              {(job.status === 'open' || job.status === 'paused') && (
                <HStack>
                  <Button size="sm" variant="outline" colorPalette="orange" onClick={() => setConfirmOpen(true)}>
                    <Icon>
                      <LuRefreshCw />
                    </Icon>
                    {t('console.qr.regenerate')}
                  </Button>
                </HStack>
              )}
            </Stack>
          </Flex>

          <ConfirmDialog
            open={confirmOpen}
            onOpenChange={setConfirmOpen}
            title={t('console.qr.confirmTitle')}
            description={t('console.qr.confirmDescription')}
            confirmLabel={t('console.qr.confirmLabel')}
            destructive
            isLoading={regenerate.isPending}
            onConfirm={() =>
              regenerate.mutate(undefined, {
                onSuccess: () => setConfirmOpen(false),
              })
            }
          />
        </>
      )}
    </QueryState>
  );
}
