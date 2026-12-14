import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';


import { Badge, Button, ButtonGroup, Card, HStack, Stack, Switch, Text } from '@chakra-ui/react';
import { TitleBar } from '@team6083/ui';

import ConfirmDialog from '../../components/ConfirmDialog';
import { QueryState } from '../../components/QueryState';
import {
  useArchiveJob,
  useCloseJob,
  useDeleteJob,
  useJobSummary,
  usePatchJob,
  usePauseJob,
  useResumeJob,
} from '../../hooks/useJobs';
import { matchPreset } from '../../jobPresets';
import { useJobContext } from './useJobContext';

export default function StatusTab() {
  const { t } = useTranslation();
  const { job } = useJobContext();
  const canEdit = job.myAccess !== 'viewer';
  const isOwner = job.myAccess === 'owner';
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

  return (<>
    <Stack gap={2}>
      <TitleBar title={t('console.statusTab.statusHeading')} level={3} />

      {!canEdit && <Text fontSize="sm" color="fg.muted">{t('console.statusTab.viewerOnly')}</Text>}

      {canEdit && <ButtonGroup size="sm">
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
      </ButtonGroup>}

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
    </Stack>

    <Stack gap={2}>
      <TitleBar title={t('console.statusTab.switchesHeading')} level={3} />

      <HStack wrap="wrap" gap={2}>
        <Badge colorPalette="blue">
          {(() => {
            const preset = matchPreset(job);
            return preset ? t(`console.jobs.presets.${preset}.name`) : t('console.jobs.presets.custom');
          })()}
        </Badge>
        {(['skuResolution', 'locationSwitching', 'duplicateWarning', 'quantityInput'] as const).map((key) => (
          <Badge key={key} colorPalette={job[key] ? 'green' : 'gray'} variant={job[key] ? 'solid' : 'outline'}>
            {t(`console.jobs.switches.${key}`)}: {job[key] ? t('console.statusTab.switchOn') : t('console.statusTab.switchOff')}
          </Badge>
        ))}
      </HStack>
      <Text fontSize="sm" color="fg.muted">
        {t('console.statusTab.switchesFixed')}
      </Text>
    </Stack>

    <Stack gap={2}>
      <TitleBar title={t('console.statusTab.normalizationHeading')} level={3} />

      <Stack gap={1}>
        <Switch.Root
          checked={job.normalizeUpcEan}
          disabled={!canEdit || job.status === 'closed' || patch.isPending}
          onCheckedChange={(d) => patch.mutate({ normalizeUpcEan: d.checked })}
        >
          <Switch.HiddenInput />
          <Switch.Control />
          <Switch.Label>{t('console.jobs.normalizeUpcEan')}</Switch.Label>
        </Switch.Root>

        {job.status === 'closed' && (
          <Text fontSize="sm" color="fg.muted">
            {t('console.statusTab.normalizationLocked')}
          </Text>
        )}
      </Stack>
    </Stack>

    {isOwner && (
      <Stack gap={2}>
        <TitleBar title={t('console.statusTab.archiveHeading')} level={3} />

        <HStack>
          <Button size="sm" variant="outline" loading={archive.isPending} onClick={() => archive.mutate()}>
            {job.archived ? t('console.statusTab.unarchive') : t('console.statusTab.archive')}
          </Button>
        </HStack>
      </Stack>
    )}

    {isOwner && (<>
      <Card.Root size="sm" borderWidth="1px" borderColor="border.error">
        <Card.Header>
          <Card.Title color="fg.error">{t('console.statusTab.dangerZone')}</Card.Title>
          <Card.Description>{t('console.statusTab.dangerDescription')}</Card.Description>
        </Card.Header>
        <Card.Body>
          <ButtonGroup size="sm" colorPalette="red">
            <Button onClick={() => setDeleteConfirmOpen(true)}>
              {t('console.statusTab.deleteJob')}
            </Button>
          </ButtonGroup>
        </Card.Body>
      </Card.Root>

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
    </>)}
  </>);
}
