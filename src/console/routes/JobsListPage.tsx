import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

import { Badge, Button, ButtonGroup, Card, CloseButton, Collapsible, Dialog, Field, HStack, Input, NativeSelect, Portal, RadioGroup, Separator, Stack, Switch, Text, Textarea } from '@chakra-ui/react';
import { FilterBar } from '@team6083/ui';
import { LuChevronDown, LuPlus } from 'react-icons/lu';

import type { JobListItem, JobScope, JobStatus } from '../api/types';
import UserChip from '../components/UserChip';
import GenericTable, { type Column } from '../components/GenericTable';
import PageHeader from '../components/PageHeader';
import ResponsiveButton from '../components/ResponsiveButton';
import { QueryState } from '../components/QueryState';
import StatusBadge from '../components/StatusBadge';
import { useCreateJob, useJobsList } from '../hooks/useJobs';
import { useSettings } from '../hooks/useSettings';
import { matchPreset, PRESET_IDS, PRESETS, type JobSwitchSet, type PresetId } from '../jobPresets';

function useColumns(): Column<JobListItem>[] {
  const { t } = useTranslation();
  return [
    { dataKey: 'name', header: t('console.fields.name'), sortable: true, render: (j) => j.name },
    { dataKey: 'status', header: t('console.fields.status'), sortable: true, render: (j) => <StatusBadge status={j.status} /> },
    { dataKey: 'owner', header: t('console.jobs.columns.owner'), render: (j) => <UserChip name={j.owner.name} photoUrl={j.owner.photoUrl} /> },
    { dataKey: 'createdAt', header: t('console.jobs.columns.created'), sortable: true, render: (j) => new Date(j.createdAt).toLocaleString() },
    { dataKey: 'updatedAt', header: t('console.jobs.columns.updated'), sortable: true, render: (j) => new Date(j.updatedAt).toLocaleString() },
    { dataKey: 'totalUnits', header: t('console.jobs.columns.totalUnits'), sortable: true, render: (j) => j.totalUnits },
    { dataKey: 'unknownCount', header: t('console.jobs.columns.unknown'), sortable: true, render: (j) => j.unknownCount },
  ];
}

export default function JobsListPage() {
  const { t } = useTranslation();
  const columns = useColumns();
  const [status, setStatus] = useState<JobStatus | ''>('');
  const [archived, setArchived] = useState(false);
  const [scope, setScope] = useState<JobScope>('all');
  const [search, setSearch] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const navigate = useNavigate();

  const { data, isLoading, error } = useJobsList({ status: status || undefined, archived, search: search || undefined, scope });

  return (
    <>
      <PageHeader
        title={t('console.jobs.title')}
        actions={
          <ResponsiveButton size="sm" icon={<LuPlus />} label={t('console.jobs.create')} onClick={() => setCreateOpen(true)} />
        }
      />

      <FilterBar
        mb={4}
        search={{ value: search, onChange: setSearch, placeholder: t('console.jobs.searchPlaceholder') }}
        activeCount={(status ? 1 : 0) + (archived ? 1 : 0) + (scope !== 'all' ? 1 : 0)}
        onClear={() => {
          setStatus('');
          setArchived(false);
          setScope('all');
        }}
      >
        <Field.Root>
          <Field.Label>{t('console.jobs.scope.label')}</Field.Label>
          <NativeSelect.Root size="sm">
            <NativeSelect.Field value={scope} onChange={(e) => setScope(e.target.value as JobScope)}>
              <option value="all">{t('console.jobs.scope.all')}</option>
              <option value="mine">{t('console.jobs.scope.mine')}</option>
              <option value="shared">{t('console.jobs.scope.shared')}</option>
            </NativeSelect.Field>
            <NativeSelect.Indicator />
          </NativeSelect.Root>
        </Field.Root>

        <Field.Root>
          <Field.Label>{t('console.fields.status')}</Field.Label>
          <NativeSelect.Root size="sm">
            <NativeSelect.Field value={status} onChange={(e) => setStatus(e.target.value as JobStatus | '')}>
              <option value="">{t('console.jobs.allStatuses')}</option>
              <option value="open">{t('console.status.open')}</option>
              <option value="paused">{t('console.status.paused')}</option>
              <option value="closed">{t('console.status.closed')}</option>
            </NativeSelect.Field>
            <NativeSelect.Indicator />
          </NativeSelect.Root>
        </Field.Root>

        <Switch.Root size="sm" checked={archived} onCheckedChange={(d) => setArchived(d.checked)}>
          <Switch.HiddenInput />
          <Switch.Control />
          <Switch.Label>{t('console.jobs.showArchived')}</Switch.Label>
        </Switch.Root>
      </FilterBar>

      <QueryState isLoading={isLoading} error={error} hasData={data !== undefined}>
        <GenericTable
          items={data?.jobs ?? []}
          columns={columns}
          keyFn={(j) => j.id}
          defaultSortBy={['updatedAt', -1]}
          emptyMessage={t('console.jobs.empty')}
          onRowClick={(j) => navigate(`/jobs/${j.id}`)}
        />
      </QueryState>

      <CreateJobDialog open={createOpen} onOpenChange={setCreateOpen} />
    </>
  );
}

const SWITCH_KEYS = ['skuResolution', 'locationSwitching', 'duplicateWarning', 'quantityInput'] as const;

function CreateJobDialog(props: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { open, onOpenChange } = props;
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [normalizeUpcEan, setNormalizeUpcEan] = useState(false);
  const [switches, setSwitches] = useState<JobSwitchSet>(PRESETS.receiving);
  const { data: settings } = useSettings();
  const preset = matchPreset(switches);
  const prefixUnset = settings !== undefined && settings.locationPrefix.length === 0;
  // What the chosen type turns on, shown as tags so the switches only open on "Customize".
  const enabledTags = [...SWITCH_KEYS.filter((key) => switches[key]), ...(normalizeUpcEan ? (['normalizeUpcEan'] as const) : [])];
  const navigate = useNavigate();
  const createJob = useCreateJob();

  const reset = () => {
    setName('');
    setDescription('');
    setNormalizeUpcEan(false);
    setSwitches(PRESETS.receiving);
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
              <Stack gap="4">
                <Field.Root required>
                  <Field.Label>
                    {t('console.fields.name')} <Field.RequiredIndicator />
                  </Field.Label>
                  <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
                </Field.Root>
                <Field.Root>
                  <Field.Label>{t('console.jobs.createDialog.description')}</Field.Label>
                  <Textarea value={description} onChange={(e) => setDescription(e.target.value)} maxLength={2000} />
                </Field.Root>
                <Field.Root>
                  <Field.Label>{t('console.jobs.presetLabel')}</Field.Label>
                  <RadioGroup.Root
                    value={preset ?? 'custom'}
                    onValueChange={(d) => {
                      if (d.value && d.value !== 'custom') setSwitches(PRESETS[d.value as PresetId]);
                    }}
                  >
                    <Stack gap="2">
                      {PRESET_IDS.map((id) => (
                        <RadioGroup.Item key={id} value={id}>
                          <RadioGroup.ItemHiddenInput />
                          <RadioGroup.ItemIndicator />
                          <Stack gap="0">
                            <RadioGroup.ItemText>{t(`console.jobs.presets.${id}.name`)}</RadioGroup.ItemText>
                            <Text textStyle="xs" color="fg.muted">
                              {t(`console.jobs.presets.${id}.description`)}
                            </Text>
                          </Stack>
                        </RadioGroup.Item>
                      ))}
                      {preset === null && (
                        <RadioGroup.Item value="custom" disabled>
                          <RadioGroup.ItemHiddenInput />
                          <RadioGroup.ItemIndicator />
                          <RadioGroup.ItemText>{t('console.jobs.presets.custom')}</RadioGroup.ItemText>
                        </RadioGroup.Item>
                      )}
                    </Stack>
                  </RadioGroup.Root>
                </Field.Root>
                {/* unmountOnExit: a closed Content leaves no empty Stack child, so no stray gap. */}
                <Collapsible.Root unmountOnExit>
                  <Stack gap="3">
                    <HStack justify="space-between" align="center">
                      <HStack gap="2" wrap="wrap">
                        <Text textStyle="sm" color="fg.muted">
                          {t('console.jobs.includes')}
                        </Text>
                        {enabledTags.length === 0 ? (
                          <Text textStyle="sm" color="fg.muted">
                            {t('console.jobs.includesNothing')}
                          </Text>
                        ) : (
                          enabledTags.map((key) => (
                            <Badge key={key} colorPalette="blue">
                              {t(`console.jobs.switchTags.${key}`)}
                            </Badge>
                          ))
                        )}
                      </HStack>
                      <Collapsible.Trigger asChild>
                        <Button size="xs" variant="outline">
                          {t('console.jobs.customize')} <LuChevronDown />
                        </Button>
                      </Collapsible.Trigger>
                    </HStack>
                    {switches.locationSwitching && prefixUnset && (
                      <Text textStyle="xs" color="fg.error">
                        {t('console.jobs.locationPrefixUnset')}
                      </Text>
                    )}
                    <Collapsible.Content>
                      <Card.Root variant="outline" size="sm">
                        <Card.Body>
                          <Stack gap="4">
                            {SWITCH_KEYS.map((key) => (
                              <Field.Root key={key}>
                                <Switch.Root checked={switches[key]} onCheckedChange={(d) => setSwitches((s) => ({ ...s, [key]: d.checked }))}>
                                  <Switch.HiddenInput />
                                  <Switch.Control />
                                  <Switch.Label>{t(`console.jobs.switches.${key}`)}</Switch.Label>
                                </Switch.Root>
                                <Field.HelperText>{t(`console.jobs.switches.${key}Hint`)}</Field.HelperText>
                              </Field.Root>
                            ))}
                            <Separator />
                            <Switch.Root checked={normalizeUpcEan} onCheckedChange={(d) => setNormalizeUpcEan(d.checked)}>
                              <Switch.HiddenInput />
                              <Switch.Control />
                              <Switch.Label>{t('console.jobs.normalizeUpcEan')}</Switch.Label>
                            </Switch.Root>
                          </Stack>
                        </Card.Body>
                      </Card.Root>
                    </Collapsible.Content>
                  </Stack>
                </Collapsible.Root>
                {createJob.error && (
                  <Field.Root invalid>
                    <Field.ErrorText>{(createJob.error as Error).message}</Field.ErrorText>
                  </Field.Root>
                )}
              </Stack>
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
                      { name: name.trim(), description: description.trim() || undefined, normalizeUpcEan, ...switches },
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
