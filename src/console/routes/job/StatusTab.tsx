import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Box, Button, ButtonGroup, Heading, Stack, Switch, Text } from '@chakra-ui/react';
import ConfirmDialog from '../../components/ConfirmDialog';
import { QueryState } from '../../components/QueryState';
import { useJobContext } from './useJobContext';
import {
  useArchiveJob,
  useCloseJob,
  useDeleteJob,
  useJobSummary,
  usePatchJob,
  usePauseJob,
  useResumeJob,
} from '../../hooks/useJobs';

export default function StatusTab() {
  const { job, session } = useJobContext();
  const navigate = useNavigate();
  const pause = usePauseJob(job.id);
  const resume = useResumeJob(job.id);
  const close = useCloseJob(job.id);
  const patch = usePatchJob(job.id);
  const archive = useArchiveJob(job.id, !job.archived);
  const deleteJob = useDeleteJob(job.id);

  const [closeConfirmOpen, setCloseConfirmOpen] = useState(false);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const { data: summary } = useJobSummary(job.id, closeConfirmOpen);

  return (
    <Stack gap={8} maxW="lg">
      <Box>
        <Heading size="sm" mb={3}>
          Status
        </Heading>
        <ButtonGroup size="sm">
          {job.status === 'open' && (
            <Button loading={pause.isPending} onClick={() => pause.mutate()}>
              Pause
            </Button>
          )}
          {job.status === 'paused' && (
            <Button loading={resume.isPending} onClick={() => resume.mutate()}>
              Resume
            </Button>
          )}
          {job.status !== 'closed' && (
            <Button colorPalette="red" variant="outline" onClick={() => setCloseConfirmOpen(true)}>
              Close job
            </Button>
          )}
        </ButtonGroup>

        <ConfirmDialog
          open={closeConfirmOpen}
          onOpenChange={setCloseConfirmOpen}
          title="Close this job?"
          destructive
          confirmLabel="Close job"
          isLoading={close.isPending}
          description={
            <QueryState isLoading={!summary} error={undefined}>
              {summary && (
                <Stack gap={1} textAlign="left">
                  <Text>This freezes the current result. {summary.unknowns.length} unknown line(s) will remain unresolved.</Text>
                  <Text fontWeight="medium">
                    Total units: {summary.lines.reduce((sum, l) => sum + l.quantity, 0)}
                  </Text>
                </Stack>
              )}
            </QueryState>
          }
          onConfirm={() => close.mutate(undefined, { onSuccess: () => setCloseConfirmOpen(false) })}
        />
      </Box>

      <Box>
        <Heading size="sm" mb={3}>
          Normalization
        </Heading>
        <Switch.Root
          checked={job.normalizeUpcEan}
          disabled={job.status === 'closed' || patch.isPending}
          onCheckedChange={(d) => patch.mutate({ normalizeUpcEan: d.checked })}
        >
          <Switch.HiddenInput />
          <Switch.Control />
          <Switch.Label>Normalize UPC-A to EAN-13 for matching</Switch.Label>
        </Switch.Root>
        {job.status === 'closed' && (
          <Text fontSize="sm" color="fg.muted" mt={1}>
            Cannot change the normalization switch on a closed job.
          </Text>
        )}
      </Box>

      {session?.isAdmin && (
        <Box>
          <Heading size="sm" mb={3}>
            Archive
          </Heading>
          <Button size="sm" variant="outline" loading={archive.isPending} onClick={() => archive.mutate()}>
            {job.archived ? 'Unarchive job' : 'Archive job'}
          </Button>
        </Box>
      )}

      {session?.isAdmin && (
        <Box borderWidth="1px" borderColor="border.error" rounded="md" p={4}>
          <Heading size="sm" mb={2} color="fg.error">
            Danger zone
          </Heading>
          <Text fontSize="sm" color="fg.muted" mb={3}>
            Permanently deletes this job and all its events. This cannot be undone.
          </Text>
          <Button size="sm" colorPalette="red" onClick={() => setDeleteConfirmOpen(true)}>
            Delete job
          </Button>

          <ConfirmDialog
            open={deleteConfirmOpen}
            onOpenChange={setDeleteConfirmOpen}
            title="Delete job"
            destructive
            confirmLabel="Delete permanently"
            requireText={job.name}
            isLoading={deleteJob.isPending}
            description={`This will permanently delete "${job.name}" and every scan event in it. Type the job name to confirm.`}
            onConfirm={() => deleteJob.mutate(job.name, { onSuccess: () => navigate('/jobs') })}
          />
        </Box>
      )}
    </Stack>
  );
}
