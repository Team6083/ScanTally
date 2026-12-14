import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import * as api from '../api/jobs';
import type { CorrectionBody, CreateJobBody, GeneralAccess, PatchJobBody, ShareLevel } from '../api/types';

export const useJobsList = (filters: api.JobFilters) =>
  useQuery({ queryKey: ['jobs', filters], queryFn: () => api.listJobs(filters) });

export const useJob = (id: string) => useQuery({ queryKey: ['job', id], queryFn: () => api.getJob(id) });

export const useJobSummary = (id: string, enabled = true) =>
  useQuery({ queryKey: ['job', id, 'summary'], queryFn: () => api.getJobSummary(id), enabled });

export const useJobDevices = (id: string) =>
  useQuery({ queryKey: ['job', id, 'devices'], queryFn: () => api.getJobDevices(id) });

export const useJobEvents = (id: string, filters: api.EventFilters) =>
  useQuery({ queryKey: ['job', id, 'events', filters], queryFn: () => api.getJobEvents(id, filters) });

export const useJobEventsInfinite = (id: string, filters: Omit<api.EventFilters, 'cursor'>) =>
  useInfiniteQuery({
    queryKey: ['job', id, 'events', 'infinite', filters],
    queryFn: ({ pageParam }) => api.getJobEvents(id, { ...filters, cursor: pageParam ?? undefined, limit: 200 }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    // Keep showing the current rows while a changed filter refetches, instead of a spinner.
    placeholderData: keepPreviousData,
  });

function useInvalidateJob(id: string) {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: ['job', id] });
    void qc.invalidateQueries({ queryKey: ['jobs'] });
  };
}

export function useCreateJob() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateJobBody) => api.createJob(body),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['jobs'] }),
  });
}

export function usePatchJob(id: string) {
  const invalidate = useInvalidateJob(id);
  return useMutation({ mutationFn: (body: PatchJobBody) => api.patchJob(id, body), onSuccess: invalidate });
}

export function usePauseJob(id: string) {
  const invalidate = useInvalidateJob(id);
  return useMutation({ mutationFn: () => api.pauseJob(id), onSuccess: invalidate });
}

export function useResumeJob(id: string) {
  const invalidate = useInvalidateJob(id);
  return useMutation({ mutationFn: () => api.resumeJob(id), onSuccess: invalidate });
}

export function useCloseJob(id: string) {
  const invalidate = useInvalidateJob(id);
  return useMutation({ mutationFn: () => api.closeJob(id), onSuccess: invalidate });
}

export function useRegenerateToken(id: string) {
  const invalidate = useInvalidateJob(id);
  return useMutation({ mutationFn: () => api.regenerateToken(id), onSuccess: invalidate });
}

export function useRevokeDevice(jobId: string) {
  const invalidate = useInvalidateJob(jobId);
  return useMutation({ mutationFn: (deviceId: string) => api.revokeDevice(jobId, deviceId), onSuccess: invalidate });
}

export function useApplyLateDecisions(jobId: string) {
  const invalidate = useInvalidateJob(jobId);
  return useMutation({
    mutationFn: ({ eventIds, decision }: { eventIds: string[]; decision: 'accepted' | 'rejected' }) =>
      api.applyLateDecisions(jobId, eventIds, decision),
    onSuccess: invalidate,
  });
}

export function useApplyCorrection(jobId: string) {
  const invalidate = useInvalidateJob(jobId);
  return useMutation({ mutationFn: (body: CorrectionBody) => api.applyCorrection(jobId, body), onSuccess: invalidate });
}

export function useRefreezeJob(jobId: string) {
  const invalidate = useInvalidateJob(jobId);
  return useMutation({ mutationFn: () => api.refreezeJob(jobId), onSuccess: invalidate });
}

export function useArchiveJob(jobId: string, archived: boolean) {
  const invalidate = useInvalidateJob(jobId);
  return useMutation({
    mutationFn: () => (archived ? api.archiveJob(jobId) : api.unarchiveJob(jobId)),
    onSuccess: invalidate,
  });
}

export function useDeleteJob(jobId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (confirmName: string) => api.deleteJob(jobId, confirmName),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['jobs'] }),
  });
}

export const useJobShares = (jobId: string, enabled = true) =>
  useQuery({ queryKey: ['job', jobId, 'shares'], queryFn: () => api.getJobShares(jobId), enabled });

export const useUserSearch = (q: string) =>
  useQuery({ queryKey: ['users', q], queryFn: () => api.searchUsers(q), enabled: q.trim().length > 0 });

export function useSetShare(jobId: string) {
  const invalidate = useInvalidateJob(jobId);
  return useMutation({
    mutationFn: ({ sub, level }: { sub: string; level: ShareLevel }) => api.putJobShare(jobId, sub, level),
    onSuccess: invalidate,
  });
}

export function useRemoveShare(jobId: string) {
  const invalidate = useInvalidateJob(jobId);
  return useMutation({ mutationFn: (sub: string) => api.deleteJobShare(jobId, sub), onSuccess: invalidate });
}

export function useSetGeneralAccess(jobId: string) {
  const invalidate = useInvalidateJob(jobId);
  return useMutation({ mutationFn: (level: GeneralAccess) => api.putGeneralAccess(jobId, level), onSuccess: invalidate });
}

export function useTransferJob(jobId: string) {
  const invalidate = useInvalidateJob(jobId);
  return useMutation({ mutationFn: (sub: string) => api.transferJob(jobId, sub), onSuccess: invalidate });
}
