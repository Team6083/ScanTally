import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';

import { Badge, Box, Button, Field, Heading, Input, Stack, Table, Text } from '@chakra-ui/react';
import { TitleBar } from '@team6083/ui';

import type { JobMappingUsingPrefix, MappingUsingPrefix } from '../api/settings';
import PageHeader from '../components/PageHeader';
import { QueryState } from '../components/QueryState';
import { usePutSettings, useSettings } from '../hooks/useSettings';

export default function SettingsPage() {
  const { t } = useTranslation();
  const { data, isLoading, error } = useSettings();

  return (
    <>
      <PageHeader title={t('console.settings.title')} />
      <QueryState isLoading={isLoading} error={error} hasData={data !== undefined}>
        {data && <SettingsForm initialPrefix={data.locationPrefix} />}
      </QueryState>
    </>
  );
}

function SettingsForm({ initialPrefix }: { initialPrefix: string }) {
  const { t } = useTranslation();
  const putSettings = usePutSettings();
  const [prefix, setPrefix] = useState(initialPrefix);
  const [affected, setAffected] = useState<MappingUsingPrefix[] | null>(null);
  const [affectedJob, setAffectedJob] = useState<JobMappingUsingPrefix[] | null>(null);

  return (
    <Stack gap={6} maxW="lg">
      <Box>
        <TitleBar
          title={t('console.settings.prefixHeading')}
          level={2}
          description={t('console.settings.prefixDescription')}
          mb={4}
        />

        <Field.Root>
          <Field.Label>{t('console.settings.prefixLabel')}</Field.Label>
          <Input value={prefix} onChange={(e) => setPrefix(e.target.value)} maxLength={40} placeholder={t('console.settings.prefixPlaceholder')} />
        </Field.Root>
        {putSettings.error && <Text color="fg.error">{(putSettings.error as Error).message}</Text>}
        <Button
          size="sm"
          mt={3}
          loading={putSettings.isPending}
          onClick={() =>
            putSettings.mutate(prefix, {
              onSuccess: (res) => {
                setAffected(res.mappingsUsingPrefix);
                setAffectedJob(res.jobMappingsUsingPrefix);
              },
            })
          }
        >
          {t('common.save')}
        </Button>
      </Box>

      {affected && (
        <Box>
          <Heading size="sm" mb={2}>
            {t('console.settings.affectedGlobal')}
          </Heading>
          {affected.length === 0 ? (
            <Text color="fg.muted">{t('console.settings.none')}</Text>
          ) : (
            <>
              <Text fontSize="sm" color="fg.muted" mb={3}>
                {t('console.settings.keptAsIs')}
              </Text>
              <Table.ScrollArea borderWidth="1px" rounded="md">
                <Table.Root size="sm">
                  <Table.Header>
                    <Table.Row>
                      <Table.ColumnHeader>{t('console.fields.barcode')}</Table.ColumnHeader>
                      <Table.ColumnHeader>{t('console.fields.sku')}</Table.ColumnHeader>
                    </Table.Row>
                  </Table.Header>
                  <Table.Body>
                    {affected.map((m) => (
                      <Table.Row key={m.id}>
                        <Table.Cell>
                          {m.barcodeNorm} <Badge colorPalette="orange">{t('console.settings.prefixMatch')}</Badge>
                        </Table.Cell>
                        <Table.Cell>{m.sku}</Table.Cell>
                      </Table.Row>
                    ))}
                  </Table.Body>
                </Table.Root>
              </Table.ScrollArea>
            </>
          )}
        </Box>
      )}
      {affectedJob && (
        <Box>
          <Heading size="sm" mb={2}>
            {t('console.settings.affectedJob')}
          </Heading>
          {affectedJob.length === 0 ? (
            <Text color="fg.muted">{t('console.settings.none')}</Text>
          ) : (
            <Table.ScrollArea borderWidth="1px" rounded="md">
              <Table.Root size="sm">
                <Table.Header>
                  <Table.Row>
                    <Table.ColumnHeader>{t('console.fields.barcode')}</Table.ColumnHeader>
                    <Table.ColumnHeader>{t('console.fields.sku')}</Table.ColumnHeader>
                    <Table.ColumnHeader>{t('console.fields.job')}</Table.ColumnHeader>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {affectedJob.map((m) => (
                    <Table.Row key={m.id}>
                      <Table.Cell>
                        {m.barcodeNorm} <Badge colorPalette="orange">{t('console.settings.prefixMatch')}</Badge>
                      </Table.Cell>
                      <Table.Cell>{m.sku}</Table.Cell>
                      <Table.Cell>
                        <Link to={`/jobs/${m.jobId}/mappings`}>{m.jobId}</Link>
                      </Table.Cell>
                    </Table.Row>
                  ))}
                </Table.Body>
              </Table.Root>
            </Table.ScrollArea>
          )}
        </Box>
      )}
    </Stack>
  );
}
