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
  { value: 'qr', label: 'Scanner QR' },
  { value: 'summary', label: 'Live summary' },
  { value: 'mappings', label: 'Job mappings' },
  { value: 'events', label: 'Events' },
  { value: 'devices', label: 'Devices' },
  { value: 'status', label: 'Status & admin' },
  { value: 'corrections', label: 'Corrections', closedOnly: true },
];

export default function JobDetailLayout() {
  const { id } = useParams<{ id: string }>();
  const jobId = id!;
  const navigate = useNavigate();
  const location = useLocation();
  const { data: session } = useSession();
  const { data, isLoading, error } = useJob(jobId);
  useJobChangesPoll(jobId, true);

  const activeTab = location.pathname.split('/').pop() ?? 'qr';
  const job = data?.job;
  const tabs = TABS.filter((t) => !t.closedOnly || job?.status === 'closed');

  return (
    <QueryState isLoading={isLoading} error={error}>
      {job && (
        <>
          <Button size="sm" variant="ghost" mb={2} onClick={() => navigate('/jobs')}>
            <Icon>
              <LuArrowLeft />
            </Icon>
            All jobs
          </Button>

          <PageHeader
            title={
              <HStack>
                {job.name}
                <StatusBadge status={job.status} />
                {job.archived && <Badge colorPalette="gray">Archived</Badge>}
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
                    Export
                    <LuChevronDown />
                  </Button>
                </Menu.Trigger>
                <Portal>
                  <Menu.Positioner>
                    <Menu.Content>
                      <Menu.Item value="summary" onClick={() => void exportJobSummaryCsv(jobId, job.name)}>
                        Summary CSV
                      </Menu.Item>
                      <Menu.Item value="events" onClick={() => void exportJobEventsCsv(jobId, job.name)}>
                        Events CSV
                      </Menu.Item>
                    </Menu.Content>
                  </Menu.Positioner>
                </Portal>
              </Menu.Root>
            }
          />

          <Tabs.Root value={activeTab} onValueChange={(d) => navigate(`/jobs/${jobId}/${d.value}`)} mb={6}>
            <Tabs.List overflowX="auto">
              {tabs.map((t) => (
                <Tabs.Trigger key={t.value} value={t.value}>
                  {t.label}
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
