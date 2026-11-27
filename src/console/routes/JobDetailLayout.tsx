import { useTranslation } from 'react-i18next';
import { Outlet, useLocation, useNavigate, useParams } from 'react-router-dom';
import { Badge, Button, HStack, Icon, Menu, Portal, Stack, Tabs } from '@chakra-ui/react';
import { LuArrowLeft, LuChevronDown, LuDownload } from 'react-icons/lu';
import PageHeader from '../components/PageHeader';
import StatusBadge from '../components/StatusBadge';
import { QueryState } from '../components/QueryState';
import { useJob } from '../hooks/useJobs';
import { useJobChangesPoll } from '../hooks/useJobChangesPoll';
import { useSession } from '../hooks/useSession';
import { exportJobEventsCsv, exportJobSummaryCsv } from '../api/jobs';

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
          <Button size="sm" variant="ghost" mb={2} onClick={() => navigate('/jobs')}>
            <Icon>
              <LuArrowLeft />
            </Icon>
            {t('console.job.allJobs')}
          </Button>

          <PageHeader
            title={
              <HStack>
                {job.name}
                <StatusBadge status={job.status} />
                {job.archived && <Badge colorPalette="gray">{t('console.job.archived')}</Badge>}
              </HStack>
            }
            subtitle={job.description || undefined}
            actions={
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
            }
          />

          <Tabs.Root value={activeTab} onValueChange={(d) => navigate(`/jobs/${jobId}/${d.value}`)} mb={6}>
            <Tabs.List overflowX="auto">
              {tabs.map((tab) => (
                <Tabs.Trigger key={tab.value} value={tab.value}>
                  {t(tab.labelKey)}
                </Tabs.Trigger>
              ))}
            </Tabs.List>
          </Tabs.Root>

          <Stack gap={4}>
            <Outlet context={{ job, session }} />
          </Stack>
        </>
      )}
    </QueryState>
  );
}
