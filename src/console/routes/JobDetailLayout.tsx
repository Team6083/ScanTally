import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Outlet, useLocation, useNavigate, useParams, Link as RouterLink } from 'react-router-dom';

import { Badge, HStack, IconButton, Menu, Portal, Stack, Tabs } from '@chakra-ui/react';
import { LuArrowLeft, LuChevronDown, LuDownload } from 'react-icons/lu';

import { exportJobEventsCsv, exportJobSummaryCsv } from '../api/jobs';
import { QueryState } from '../components/QueryState';
import StatusBadge from '../components/StatusBadge';
import { useJobChangesPoll } from '../hooks/useJobChangesPoll';
import { useJob } from '../hooks/useJobs';
import { useSession } from '../hooks/useSession';
import PageHeader from '../components/PageHeader';
import ResponsiveButton from '../components/ResponsiveButton';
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

  // The tab list element, held in state (not a ref) so the effects below re-run whenever the list
  // remounts — e.g. after QueryState swapped it out for an error and back.
  const { i18n } = useTranslation();
  const [tabList, setTabList] = useState<HTMLDivElement | null>(null);

  // Keep the active tab visible when the tab list overflows horizontally (mobile). Jump straight
  // there the first time a list appears (deep link / first load), animate on later tab changes.
  const centredOnce = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = tabList?.querySelector<HTMLElement>('[data-selected]');
    if (!tabList || !el) return;
    const listRect = tabList.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    const offset = elRect.left - listRect.left - (listRect.width - elRect.width) / 2;
    const first = centredOnce.current !== tabList;
    centredOnce.current = tabList;
    tabList.scrollTo({ left: tabList.scrollLeft + offset, behavior: first ? 'instant' : 'smooth' });
  }, [tabList, activeTab, tabs.length]);

  // Fade the edges that have more tabs scrolled out of view.
  const [overflow, setOverflow] = useState({ left: false, right: false });
  const updateOverflow = useCallback(() => {
    if (!tabList) return;
    const left = tabList.scrollLeft > 1;
    const right = tabList.scrollLeft + tabList.clientWidth < tabList.scrollWidth - 1;
    setOverflow((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
  }, [tabList]);
  useEffect(() => {
    if (!tabList) return;
    // ResizeObserver also reports each target once on observe(), which sets the initial state.
    // Watch the triggers too: their widths change (font load, language switch) without the list's
    // own box resizing.
    const observer = new ResizeObserver(updateOverflow);
    observer.observe(tabList);
    for (const child of Array.from(tabList.children)) observer.observe(child);
    return () => observer.disconnect();
  }, [tabList, updateOverflow, tabs.length, i18n.language]);
  const fade = '24px';
  const tabListMask = `linear-gradient(to right, ${overflow.left ? 'transparent' : 'black'}, black ${fade}, black calc(100% - ${fade}), ${overflow.right ? 'transparent' : 'black'})`;

  return (
    <QueryState isLoading={isLoading} error={error} hasData={!!job}>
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
                  <ResponsiveButton size="sm" variant="outline" icon={<LuDownload />} label={t('console.job.export')} trailing={<LuChevronDown />} />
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
            <Tabs.List
              ref={setTabList}
              overflowX="auto"
              overflowY="hidden"
              onScroll={updateOverflow}
              css={{
                scrollbarWidth: 'none',
                '&::-webkit-scrollbar': { display: 'none' },
                maskImage: tabListMask,
                WebkitMaskImage: tabListMask,
              }}
            >
              {tabs.map((tab) => (
                <Tabs.Trigger
                  key={tab.value}
                  value={tab.value}
                  flexShrink={0}
                  whiteSpace="nowrap"
                  // The list clips vertically (overflowY hidden), so keep the focus ring and the
                  // selected indicator inside the list's padding box instead of over its border.
                  focusVisibleRing="inside"
                  css={{ '--indicator-offset-y': '0px' }}
                >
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
