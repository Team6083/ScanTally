import { useTranslation } from 'react-i18next';

import { Badge, Button, Text } from '@chakra-ui/react';
import { LuSmartphone } from 'react-icons/lu';
import { DataTable, EmptyState, type DataColumn } from '@team6083/ui';

import type { JobDeviceRow } from '../../api/types';
import { QueryState } from '../../components/QueryState';
import { useJobDevices, useRevokeDevice } from '../../hooks/useJobs';
import { useJobContext } from './useJobContext';

export default function DevicesTab() {
  const { t } = useTranslation();
  const { job } = useJobContext();
  const { data, isLoading, error } = useJobDevices(job.id);
  const revoke = useRevokeDevice(job.id);

  const columns: DataColumn<JobDeviceRow>[] = [
    {
      key: 'device',
      header: t('console.devices.columns.device'),
      priority: 'primary',
      cell: (d) => <Text fontFamily="mono" fontSize="xs">{d.device_id.slice(0, 12)}</Text>,
    },
    { key: 'scannerName', header: t('console.devices.columns.scannerName'), cell: (d) => d.scanner_name },
    { key: 'firstSeen', header: t('console.devices.columns.firstSeen'), priority: 'secondary', cell: (d) => new Date(d.first_seen_at).toLocaleString() },
    { key: 'lastSeen', header: t('console.devices.columns.lastSeen'), cell: (d) => new Date(d.last_seen_at).toLocaleString() },
    { key: 'events', header: t('console.devices.columns.events'), numeric: true, cell: (d) => d.event_count },
    {
      key: 'status',
      header: t('console.fields.status'),
      cell: (d) => (d.revoked_at ? <Badge colorPalette="red">{t('console.devices.revoked')}</Badge> : <Badge colorPalette="green">{t('console.devices.active')}</Badge>),
    },
    {
      key: 'actions',
      header: '',
      cell: (d) =>
        !d.revoked_at && (
          <Button size="xs" colorPalette="red" variant="outline" loading={revoke.isPending} onClick={() => revoke.mutate(d.device_id)}>
            {t('console.devices.disconnect')}
          </Button>
        ),
    },
  ];

  return (
    <QueryState isLoading={isLoading} error={error} hasData={data !== undefined}>
      <DataTable
        rows={data?.devices ?? []}
        columns={columns}
        getRowId={(d) => d.device_id}
        empty={<EmptyState title={t('console.devices.empty')} icon={<LuSmartphone />} />}
      />
    </QueryState>
  );
}
