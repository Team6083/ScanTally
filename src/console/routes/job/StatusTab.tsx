import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { Box, Button, ButtonGroup, Heading, Stack, Switch, Text } from '@chakra-ui/react';
import ConfirmDialog from '../../components/ConfirmDialog';
import { QueryState } from '../../components/QueryState';
import { useJobContext } from './useJobContext';
import {
  useArchiveJob,
  useCloseJob,
  useDeleteJob,
  useJobSummary,
  usePatchJob,
  usePauseJob,
  useResumeJob,
} from '../../hooks/useJobs';

export default function StatusTab() {
  const { t } = useTranslation();
  const { job, session } = useJobContext();
  const navigate = useNavigate();
  const pause = usePauseJob(job.id);
  const resume = useResumeJob(job.id);
  const close = useCloseJob(job.id);
  const patch = usePatchJob(job.id);
  const archive = useArchiveJob(job.id, !job.archived);
  const deleteJob = useDeleteJob(job.id);

  const [closeConfirmOpen, setCloseConfirmOpen] = useState(false);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const { data: summary } = useJobSummary(job.id, closeConfirmOpen);

  return (
    <Stack gap={8} maxW="lg">
      <Box>
        <Heading size="sm" mb={3}>
          {t('console.statusTab.statusHeading')}
        </Heading>
        <ButtonGroup size="sm">
          {job.status === 'open' && (
            <Button loading={pause.isPending} onClick={() => pause.mutate()}>
              {t('console.statusTab.pause')}
            </Button>
          )}
          {job.status === 'paused' && (
            <Button loading={resume.isPending} onClick={() => resume.mutate()}>
              {t('console.statusTab.resume')}
            </Button>
          )}
          {job.status !== 'closed' && (
            <Button colorPalette="red" variant="outline" onClick={() => setCloseConfirmOpen(true)}>
              {t('console.statusTab.closeJob')}
            </Button>
          )}
        </ButtonGroup>

        <ConfirmDialog
          open={closeConfirmOpen}
          onOpenChange={setCloseConfirmOpen}
          title={t('console.statusTab.closeTitle')}
          destructive
          confirmLabel={t('console.statusTab.closeJob')}
          isLoading={close.isPending}
          description={
            <QueryState isLoading={!summary} error={undefined}>
              {summary && (
                <Stack gap={1} textAlign="left">
                  <Text>{t('console.statusTab.closeDescription', { count: summary.unknowns.length })}</Text>
                  <Text fontWeight="medium">
                    {t('console.statusTab.totalUnits', { count: summary.lines.reduce((sum, l) => sum + l.quantity, 0) })}
                  </Text>
                </Stack>
              )}
            </QueryState>
          }
          onConfirm={() => close.mutate(undefined, { onSuccess: () => setCloseConfirmOpen(false) })}
        />
      </Box>

      <Box>
        <Heading size="sm" mb={3}>
          {t('console.statusTab.normalizationHeading')}
        </Heading>
        <Switch.Root
          checked={job.normalizeUpcEan}
          disabled={job.status === 'closed' || patch.isPending}
          onCheckedChange={(d) => patch.mutate({ normalizeUpcEan: d.checked })}
        >
          <Switch.HiddenInput />
          <Switch.Control />
          <Switch.Label>{t('console.jobs.normalizeUpcEan')}</Switch.Label>
        </Switch.Root>
        {job.status === 'closed' && (
          <Text fontSize="sm" color="fg.muted" mt={1}>
            {t('console.statusTab.normalizationLocked')}
          </Text>
        )}
      </Box>

      {session?.isAdmin && (
        <Box>
          <Heading size="sm" mb={3}>
            {t('console.statusTab.archiveHeading')}
          </Heading>
          <Button size="sm" variant="outline" loading={archive.isPending} onClick={() => archive.mutate()}>
            {job.archived ? t('console.statusTab.unarchive') : t('console.statusTab.archive')}
          </Button>
        </Box>
      )}

      {session?.isAdmin && (
        <Box borderWidth="1px" borderColor="border.error" rounded="md" p={4}>
          <Heading size="sm" mb={2} color="fg.error">
            {t('console.statusTab.dangerZone')}
          </Heading>
          <Text fontSize="sm" color="fg.muted" mb={3}>
            {t('console.statusTab.dangerDescription')}
          </Text>
          <Button size="sm" colorPalette="red" onClick={() => setDeleteConfirmOpen(true)}>
            {t('console.statusTab.deleteJob')}
          </Button>

          <ConfirmDialog
            open={deleteConfirmOpen}
            onOpenChange={setDeleteConfirmOpen}
            title={t('console.statusTab.deleteTitle')}
            destructive
            confirmLabel={t('console.statusTab.deleteConfirmLabel')}
            requireText={job.name}
            isLoading={deleteJob.isPending}
            description={t('console.statusTab.deleteDescription', { name: job.name })}
            onConfirm={() => deleteJob.mutate(job.name, { onSuccess: () => navigate('/jobs') })}
          />
        </Box>
      )}
    </Stack>
  );
}
