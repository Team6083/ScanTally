import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link as RouterLink, useNavigate } from 'react-router-dom';

import { Button, ButtonGroup, CloseButton, Dialog, Field, HStack, Icon, Input, Link, NativeSelect, Portal, Switch, Textarea } from '@chakra-ui/react';
import { LuPlus } from 'react-icons/lu';

import type { JobListItem, JobStatus } from '../api/types';
import GenericTable, { type Column } from '../components/GenericTable';
import PageHeader from '../components/PageHeader';
import { QueryState } from '../components/QueryState';
import StatusBadge from '../components/StatusBadge';
import { useCreateJob, useJobsList } from '../hooks/useJobs';

function useColumns(): Column<JobListItem>[] {
  const { t } = useTranslation();
  return [
    { dataKey: 'name', header: t('console.fields.name'), sortable: true, render: (j) => <Link asChild><RouterLink to={`/jobs/${j.id}`}>{j.name}</RouterLink></Link> },
    { dataKey: 'status', header: t('console.fields.status'), sortable: true, render: (j) => <StatusBadge status={j.status} /> },
    { dataKey: 'createdByName', header: t('console.jobs.columns.createdBy'), render: (j) => j.createdByName },
    { dataKey: 'createdAt', header: t('console.jobs.columns.created'), sortable: true, render: (j) => new Date(j.createdAt).toLocaleString() },
    { dataKey: 'updatedAt', header: t('console.jobs.columns.updated'), sortable: true, render: (j) => new Date(j.updatedAt).toLocaleString() },
    { dataKey: 'totalUnits', header: t('console.jobs.columns.totalUnits'), sortable: true, render: (j) => j.totalUnits },
    { dataKey: 'unknownCount', header: t('console.jobs.columns.unknown'), sortable: true, render: (j) => j.unknownCount },
  ];
}

function sortingFn(a: JobListItem, b: JobListItem, [key, order]: [string, 1 | -1]): number {
  const av = a[key as keyof JobListItem];
  const bv = b[key as keyof JobListItem];
  if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * order;
  return String(av).localeCompare(String(bv)) * order;
}

export default function JobsListPage() {
  const { t } = useTranslation();
  const columns = useColumns();
  const [status, setStatus] = useState<JobStatus | ''>('');
  const [archived, setArchived] = useState(false);
  const [search, setSearch] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const navigate = useNavigate();

  const { data, isLoading, error } = useJobsList({ status: status || undefined, archived, search: search || undefined });

  return (
    <>
      <PageHeader
        title={t('console.jobs.title')}
        actions={
          <Button size="sm" onClick={() => setCreateOpen(true)}>
            <Icon>
              <LuPlus />
            </Icon>
            {t('console.jobs.create')}
          </Button>
        }
      />

      <HStack mb={4} gap={3} flexWrap="wrap">
        <NativeSelect.Root size="sm" width="40">
          <NativeSelect.Field value={status} onChange={(e) => setStatus(e.target.value as JobStatus | '')}>
            <option value="">{t('console.jobs.allStatuses')}</option>
            <option value="open">{t('console.status.open')}</option>
            <option value="paused">{t('console.status.paused')}</option>
            <option value="closed">{t('console.status.closed')}</option>
          </NativeSelect.Field>
          <NativeSelect.Indicator />
        </NativeSelect.Root>

        <Input size="sm" maxW="xs" placeholder={t('console.jobs.searchPlaceholder')} value={search} onChange={(e) => setSearch(e.target.value)} />

        <Switch.Root size="sm" checked={archived} onCheckedChange={(d) => setArchived(d.checked)}>
          <Switch.HiddenInput />
          <Switch.Control />
          <Switch.Label>{t('console.jobs.showArchived')}</Switch.Label>
        </Switch.Root>
      </HStack>

      <QueryState isLoading={isLoading} error={error}>
        <GenericTable
          items={data?.jobs ?? []}
          columns={columns}
          keyFn={(j) => j.id}
          sortingFn={sortingFn}
          defaultSortBy={['updatedAt', -1]}
          emptyMessage={t('console.jobs.empty')}
          onRowClick={(j) => navigate(`/jobs/${j.id}`)}
        />
      </QueryState>

      <CreateJobDialog open={createOpen} onOpenChange={setCreateOpen} />
    </>
  );
}

function CreateJobDialog(props: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { open, onOpenChange } = props;
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [normalizeUpcEan, setNormalizeUpcEan] = useState(false);
  const navigate = useNavigate();
  const createJob = useCreateJob();

  const reset = () => {
    setName('');
    setDescription('');
    setNormalizeUpcEan(false);
    createJob.reset();
  };

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(d) => {
        onOpenChange(d.open);
        if (!d.open) reset();
      }}
    >
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner>
          <Dialog.Content>
            <Dialog.Header>
              <Dialog.Title>{t('console.jobs.create')}</Dialog.Title>
            </Dialog.Header>
            <Dialog.Body>
              <Field.Root required mb={4}>
                <Field.Label>
                  {t('console.fields.name')} <Field.RequiredIndicator />
                </Field.Label>
                <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
              </Field.Root>
              <Field.Root mb={4}>
                <Field.Label>{t('console.jobs.createDialog.description')}</Field.Label>
                <Textarea value={description} onChange={(e) => setDescription(e.target.value)} maxLength={2000} />
              </Field.Root>
              <Switch.Root checked={normalizeUpcEan} onCheckedChange={(d) => setNormalizeUpcEan(d.checked)}>
                <Switch.HiddenInput />
                <Switch.Control />
                <Switch.Label>{t('console.jobs.normalizeUpcEan')}</Switch.Label>
              </Switch.Root>
              {createJob.error && (
                <Field.Root invalid mt={3}>
                  <Field.ErrorText>{(createJob.error as Error).message}</Field.ErrorText>
                </Field.Root>
              )}
            </Dialog.Body>
            <Dialog.Footer>
              <ButtonGroup size="sm">
                <Button variant="outline" onClick={() => onOpenChange(false)}>
                  {t('common.cancel')}
                </Button>
                <Button
                  loading={createJob.isPending}
                  disabled={name.trim().length === 0}
                  onClick={() =>
                    createJob.mutate(
                      { name: name.trim(), description: description.trim() || undefined, normalizeUpcEan },
                      {
                        onSuccess: ({ job }) => {
                          onOpenChange(false);
                          navigate(`/jobs/${job.id}`);
                        },
                      },
                    )
                  }
                >
                  {t('console.jobs.createDialog.submit')}
                </Button>
              </ButtonGroup>
            </Dialog.Footer>
            <Dialog.CloseTrigger asChild>
              <CloseButton size="sm" />
            </Dialog.CloseTrigger>
          </Dialog.Content>
        </Dialog.Positioner>
      </Portal>
    </Dialog.Root>
  );
}
