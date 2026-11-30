import { useTranslation } from 'react-i18next';

import { Badge, Button, Table, Text } from '@chakra-ui/react';

import { QueryState } from '../../components/QueryState';
import { useJobDevices, useRevokeDevice } from '../../hooks/useJobs';
import { useJobContext } from './useJobContext';

export default function DevicesTab() {
  const { t } = useTranslation();
  const { job } = useJobContext();
  const { data, isLoading, error } = useJobDevices(job.id);
  const revoke = useRevokeDevice(job.id);

  return (
    <QueryState isLoading={isLoading} error={error}>
      <Table.ScrollArea borderWidth="1px" rounded="md">
        <Table.Root size="sm">
          <Table.Header>
            <Table.Row>
              <Table.ColumnHeader>{t('console.devices.columns.device')}</Table.ColumnHeader>
              <Table.ColumnHeader>{t('console.devices.columns.scannerName')}</Table.ColumnHeader>
              <Table.ColumnHeader>{t('console.devices.columns.firstSeen')}</Table.ColumnHeader>
              <Table.ColumnHeader>{t('console.devices.columns.lastSeen')}</Table.ColumnHeader>
              <Table.ColumnHeader>{t('console.devices.columns.events')}</Table.ColumnHeader>
              <Table.ColumnHeader>{t('console.fields.status')}</Table.ColumnHeader>
              <Table.ColumnHeader />
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {(data?.devices.length ?? 0) === 0 && (
              <Table.Row>
                <Table.Cell colSpan={7}>
                  <Text color="fg.muted" textAlign="center" py={6}>
                    {t('console.devices.empty')}
                  </Text>
                </Table.Cell>
              </Table.Row>
            )}
            {data?.devices.map((d) => (
              <Table.Row key={d.device_id}>
                <Table.Cell fontFamily="mono" fontSize="xs">
                  {d.device_id.slice(0, 12)}
                </Table.Cell>
                <Table.Cell>{d.scanner_name}</Table.Cell>
                <Table.Cell>{new Date(d.first_seen_at).toLocaleString()}</Table.Cell>
                <Table.Cell>{new Date(d.last_seen_at).toLocaleString()}</Table.Cell>
                <Table.Cell>{d.event_count}</Table.Cell>
                <Table.Cell>
                  {d.revoked_at ? <Badge colorPalette="red">{t('console.devices.revoked')}</Badge> : <Badge colorPalette="green">{t('console.devices.active')}</Badge>}
                </Table.Cell>
                <Table.Cell textAlign="right">
                  {!d.revoked_at && (
                    <Button
                      size="xs"
                      colorPalette="red"
                      variant="outline"
                      loading={revoke.isPending}
                      onClick={() => revoke.mutate(d.device_id)}
                    >
                      {t('console.devices.disconnect')}
                    </Button>
                  )}
                </Table.Cell>
              </Table.Row>
            ))}
          </Table.Body>
        </Table.Root>
      </Table.ScrollArea>
    </QueryState>
  );
}
