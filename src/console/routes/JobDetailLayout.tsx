import { useTranslation } from 'react-i18next';
import { Outlet, useLocation, useNavigate, useParams, Link as RouterLink } from 'react-router-dom';

import { Badge, Button, HStack, Icon, IconButton, Menu, Portal, Stack, Tabs } from '@chakra-ui/react';
import { LuArrowLeft, LuChevronDown, LuDownload } from 'react-icons/lu';

import { exportJobEventsCsv, exportJobSummaryCsv } from '../api/jobs';
import { QueryState } from '../components/QueryState';
import StatusBadge from '../components/StatusBadge';
import { useJobChangesPoll } from '../hooks/useJobChangesPoll';
import { useJob } from '../hooks/useJobs';
import { useSession } from '../hooks/useSession';
import PageHeader from '../components/PageHeader';
import { Tooltip } from '@team6083/ui';

const TABS = [
  { value: 'qr', labelKey: 'console.job.tabs.qr' },
  { value: 'summary', labelKey: 'console.job.tabs.summary' },
  { value: 'mappings', labelKey: 'console.job.tabs.mappings' },
  { value: 'events', labelKey: 'console.job.tabs.events' },
  { value: 'devices', labelKey: 'console.job.tabs.devices' },
  { value: 'status', labelKey: 'console.job.tabs.status' },
  { value: 'corrections', labelKey: 'console.job.tabs.corrections', closedOnly: true },
] as const;

export default function JobDetailLayout() {
  const { t } = useTranslation();
  const { id } = useParams<{ id: string }>();
  const jobId = id!;
  const navigate = useNavigate();
  const location = useLocation();
  const { data: session } = useSession();
  const { data, isLoading, error } = useJob(jobId);
  useJobChangesPoll(jobId, true);

  const activeTab = location.pathname.split('/').pop() ?? 'qr';
  const job = data?.job;
  const tabs = TABS.filter((tab) => !('closedOnly' in tab) || job?.status === 'closed');

  return (
    <QueryState isLoading={isLoading} error={error}>
      {job && (
        <>
          <PageHeader
            title={job.name}
            subtitle={job.description}
            start={(
              <Tooltip content={t('console.job.allJobs')}>
                <IconButton asChild size="sm" variant="ghost" aria-label={t('console.job.allJobs')}>
                  <RouterLink to="/jobs">
                    <LuArrowLeft />
                  </RouterLink>
                </IconButton>
              </Tooltip>
            )}
            after={(<>
              <HStack>
                <StatusBadge status={job.status} />
                {job.archived && <Badge colorPalette="gray">{t('console.job.archived')}</Badge>}
              </HStack>
            </>)}

            actions={(<>
              <Menu.Root>
                <Menu.Trigger asChild>
                  <Button size="sm" variant="outline">
                    <Icon>
                      <LuDownload />
                    </Icon>
                    {t('console.job.export')}
                    <LuChevronDown />
                  </Button>
                </Menu.Trigger>
                <Portal>
                  <Menu.Positioner>
                    <Menu.Content>
                      <Menu.Item value="summary" onClick={() => void exportJobSummaryCsv(jobId, job.name)}>
                        {t('console.job.exportSummary')}
                      </Menu.Item>
                      <Menu.Item value="events" onClick={() => void exportJobEventsCsv(jobId, job.name)}>
                        {t('console.job.exportEvents')}
                      </Menu.Item>
                    </Menu.Content>
                  </Menu.Positioner>
                </Portal>
              </Menu.Root>
            </>)}
          />

          <Tabs.Root value={activeTab} onValueChange={(d) => navigate(`/jobs/${jobId}/${d.value}`)} mb={6}>
            <Tabs.List overflowX="auto" overflowY="hidden">
              {tabs.map((tab) => (
                <Tabs.Trigger key={tab.value} value={tab.value}>
                  {t(tab.labelKey)}
                </Tabs.Trigger>
              ))}
            </Tabs.List>
          </Tabs.Root>

          <Stack gap={6}>
            <Outlet context={{ job, session }} />
          </Stack>
        </>
      )}
    </QueryState>
  );
}
