import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, Outlet, useLocation, useNavigate, useParams, Link as RouterLink } from 'react-router-dom';

import { Badge, HStack, IconButton, Menu, Portal, Stack, Tabs } from '@chakra-ui/react';
import { LuArrowLeft, LuChevronDown, LuDownload, LuUsers } from 'react-icons/lu';

import { exportJobEventsCsv, exportJobSummaryCsv } from '../api/jobs';
import { QueryState } from '../components/QueryState';
import StatusBadge from '../components/StatusBadge';
import { useJobChangesPoll } from '../hooks/useJobChangesPoll';
import { useJob } from '../hooks/useJobs';
import { useSession } from '../hooks/useSession';
import PageHeader from '../components/PageHeader';
import ResponsiveButton from '../components/ResponsiveButton';
import { Tooltip } from '@team6083/ui';
import ShareDialog from './job/ShareDialog';

const TABS = [
  { value: 'qr', labelKey: 'console.job.tabs.qr', editorOnly: true },
  { value: 'summary', labelKey: 'console.job.tabs.summary' },
  { value: 'mappings', labelKey: 'console.job.tabs.mappings' },
  { value: 'events', labelKey: 'console.job.tabs.events' },
  { value: 'devices', labelKey: 'console.job.tabs.devices', editorOnly: true },
  { value: 'status', labelKey: 'console.job.tabs.status' },
  { value: 'corrections', labelKey: 'console.job.tabs.corrections', closedOnly: true },
] as const;

/** Scroll the tab list (only the list, never the page) so its selected tab sits in the middle. */
function centreActiveTab(list: HTMLElement, behavior: ScrollBehavior) {
  const el = list.querySelector<HTMLElement>('[data-selected]');
  if (!el) return;
  const listRect = list.getBoundingClientRect();
  const elRect = el.getBoundingClientRect();
  const offset = elRect.left - listRect.left - (listRect.width - elRect.width) / 2;
  list.scrollTo({ left: list.scrollLeft + offset, behavior });
}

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
  // Viewers see results only: the scanner QR and device management are for editors and up.
  const canEdit = job?.myAccess === 'editor' || job?.myAccess === 'owner';
  const canShare = job?.myAccess === 'owner';
  const [shareOpen, setShareOpen] = useState(false);
  const tabs = TABS.filter(
    (tab) =>
      (!('closedOnly' in tab) || job?.status === 'closed') &&
      (!('editorOnly' in tab) || canEdit) &&
      (tab.value !== 'mappings' || job?.skuResolution !== false),
  );

  // The tab list element, held in state (not a ref) so the effects below re-run whenever the list
  // remounts — e.g. when switching jobs (the layout shows a spinner in between).
  const [tabList, setTabList] = useState<HTMLDivElement | null>(null);

  // Keep the active tab visible when the tab list overflows horizontally (mobile). Jump straight
  // there the first time a list appears (deep link / first load), animate on later tab changes.
  const centredOnce = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!tabList) return;
    const first = centredOnce.current !== tabList;
    centredOnce.current = tabList;
    centreActiveTab(tabList, first ? 'instant' : 'smooth');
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
    // Watch the triggers too: their widths change (font load, language switch) without the list's
    // own box resizing. ResizeObserver reports every target once on observe(), which sets the
    // initial fades; later reports are real size changes, so re-centre the active tab as well.
    let initial = true;
    const observer = new ResizeObserver(() => {
      updateOverflow();
      if (!initial) centreActiveTab(tabList, 'instant');
      initial = false;
    });
    observer.observe(tabList);
    for (const child of Array.from(tabList.children)) observer.observe(child);
    return () => observer.disconnect();
  }, [tabList, updateOverflow, tabs.length]);
  const fade = '24px';
  const tabListMask = `linear-gradient(to right, ${overflow.left ? 'transparent' : 'black'}, black ${fade}, black calc(100% - ${fade}), ${overflow.right ? 'transparent' : 'black'})`;

  return (
    // Once the job is loaded, a failed background refetch keeps the last good job on screen with no
    // banner here: the open tab's own QueryState reports it, so the two don't stack.
    <QueryState isLoading={isLoading} error={job ? undefined : error}>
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
              {canShare && (
                <ResponsiveButton size="sm" variant="outline" icon={<LuUsers />} label={t('console.job.share')} onClick={() => setShareOpen(true)} />
              )}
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

          {!tabs.some((tab) => tab.value === activeTab) && <Navigate to={`/jobs/${jobId}/summary`} replace />}

          <Stack gap={6}>
            <Outlet context={{ job, session }} />
          </Stack>

          {canShare && <ShareDialog job={job} mySub={session?.sub} open={shareOpen} onOpenChange={setShareOpen} />}
        </>
      )}
    </QueryState>
  );
}
