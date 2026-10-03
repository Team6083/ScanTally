import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Badge, Box, Button, Field, Heading, Input, Stack, Table, Text } from '@chakra-ui/react';
import PageHeader from '../components/PageHeader';
import { QueryState } from '../components/QueryState';
import { usePutSettings, useSettings } from '../hooks/useSettings';
import type { JobMappingUsingPrefix, MappingUsingPrefix } from '../api/settings';

export default function SettingsPage() {
  const { data, isLoading, error } = useSettings();

  return (
    <>
      <PageHeader title="Settings" />
      <QueryState isLoading={isLoading} error={error}>
        {data && <SettingsForm initialPrefix={data.locationPrefix} />}
      </QueryState>
    </>
  );
}

function SettingsForm({ initialPrefix }: { initialPrefix: string }) {
  const putSettings = usePutSettings();
  const [prefix, setPrefix] = useState(initialPrefix);
  const [affected, setAffected] = useState<MappingUsingPrefix[] | null>(null);
  const [affectedJob, setAffectedJob] = useState<JobMappingUsingPrefix[] | null>(null);

  return (
    <Stack gap={6} maxW="lg">
      <Box>
        <Heading size="sm" mb={2}>
          Location barcode prefix
        </Heading>
        <Text fontSize="sm" color="fg.muted" mb={3}>
          Barcodes starting with this prefix are recorded as ordinary scans (they resolve as unknown). Global and job
          mappings starting with the prefix are rejected in the editor and CSV import.
        </Text>
        <Field.Root>
          <Field.Label>Prefix</Field.Label>
          <Input value={prefix} onChange={(e) => setPrefix(e.target.value)} maxLength={40} placeholder="e.g. LOC-" />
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
          Save
        </Button>
      </Box>

      {affected && (
        <Box>
          <Heading size="sm" mb={2}>
            Existing global mappings using this prefix
          </Heading>
          {affected.length === 0 ? (
            <Text color="fg.muted">None — nothing to resolve.</Text>
          ) : (
            <>
              <Text fontSize="sm" color="fg.muted" mb={3}>
                These were kept as-is; nothing is deleted automatically.
              </Text>
              <Table.ScrollArea borderWidth="1px" rounded="md">
                <Table.Root size="sm">
                  <Table.Header>
                    <Table.Row>
                      <Table.ColumnHeader>Barcode</Table.ColumnHeader>
                      <Table.ColumnHeader>SKU</Table.ColumnHeader>
                    </Table.Row>
                  </Table.Header>
                  <Table.Body>
                    {affected.map((m) => (
                      <Table.Row key={m.id}>
                        <Table.Cell>
                          {m.barcodeNorm} <Badge colorPalette="orange">prefix match</Badge>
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
            Existing job mappings using this prefix
          </Heading>
          {affectedJob.length === 0 ? (
            <Text color="fg.muted">None — nothing to resolve.</Text>
          ) : (
            <Table.ScrollArea borderWidth="1px" rounded="md">
              <Table.Root size="sm">
                <Table.Header>
                  <Table.Row>
                    <Table.ColumnHeader>Barcode</Table.ColumnHeader>
                    <Table.ColumnHeader>SKU</Table.ColumnHeader>
                    <Table.ColumnHeader>Job</Table.ColumnHeader>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {affectedJob.map((m) => (
                    <Table.Row key={m.id}>
                      <Table.Cell>
                        {m.barcodeNorm} <Badge colorPalette="orange">prefix match</Badge>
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
