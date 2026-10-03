import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import * as api from '../api/jobMappings';
import type { ConflictResolution, JobMappingCreateBody } from '../api/types';

export const useJobMappingsList = (jobId: string) =>
  useQuery({ queryKey: ['job', jobId, 'mappings'], queryFn: () => api.listJobMappings(jobId) });

/** Job mapping changes move the job's summary and the global page's override counts. */
function useInvalidate(jobId: string) {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: ['job', jobId] });
    void qc.invalidateQueries({ queryKey: ['jobs'] });
    void qc.invalidateQueries({ queryKey: ['mappings'] });
  };
}

export function useCreateJobMapping(jobId: string) {
  const invalidate = useInvalidate(jobId);
  return useMutation({ mutationFn: (body: JobMappingCreateBody) => api.createJobMapping(jobId, body), onSuccess: invalidate });
}

export function useUpdateJobMapping(jobId: string) {
  const invalidate = useInvalidate(jobId);
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: { sku?: string; note?: string | null; reason?: string } }) =>
      api.updateJobMapping(jobId, id, body),
    onSuccess: invalidate,
  });
}

export function useDeleteJobMapping(jobId: string) {
  const invalidate = useInvalidate(jobId);
  return useMutation({
    mutationFn: ({ id, reason }: { id: string; reason?: string }) => api.deleteJobMapping(jobId, id, reason),
    onSuccess: invalidate,
  });
}

export function useCommitJobMappingsImport(jobId: string) {
  const invalidate = useInvalidate(jobId);
  return useMutation({
    mutationFn: ({ csvText, reason }: { csvText: string; reason?: string }) =>
      api.importJobMappings(jobId, csvText, false, reason),
    onSuccess: invalidate,
  });
}

export function usePromoteJobMappings(jobId: string) {
  const invalidate = useInvalidate(jobId);
  return useMutation({
    mutationFn: ({ ids, resolutions }: { ids: string[]; resolutions: Record<string, ConflictResolution> }) =>
      api.promoteJobMappings(jobId, ids, resolutions),
    onSuccess: invalidate,
  });
}
