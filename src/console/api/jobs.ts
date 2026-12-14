import { apiDelete, apiGet, apiPatch, apiPost, apiPut, downloadFile } from './client';
import type {
  ChangesResponse,
  CorrectionBody,
  CreateJobBody,
  EventsPageResponse,
  JobDeviceRow,
  JobDto,
  JobListItem,
  GeneralAccess,
  JobScope,
  JobSharesResponse,
  JobStatus,
  ShareLevel,
  UserProfile,
  JobSummaryResponse,
  PatchJobBody,
} from './types';

export interface JobFilters {
  status?: JobStatus;
  archived?: boolean;
  search?: string;
  scope?: JobScope;
}

export function listJobs(filters: JobFilters): Promise<{ jobs: JobListItem[] }> {
  const params = new URLSearchParams();
  if (filters.status) params.set('status', filters.status);
  if (filters.archived !== undefined) params.set('archived', String(filters.archived));
  if (filters.search) params.set('search', filters.search);
  if (filters.scope && filters.scope !== 'all') params.set('scope', filters.scope);
  const qs = params.toString();
  return apiGet(`/api/console/jobs${qs ? `?${qs}` : ''}`);
}

export const getJob = (id: string): Promise<{ job: JobDto }> => apiGet(`/api/console/jobs/${id}`);

export const createJob = (body: CreateJobBody): Promise<{ job: JobDto; joinUrl: string }> =>
  apiPost('/api/console/jobs', body);

export const patchJob = (id: string, body: PatchJobBody): Promise<{ job: JobDto }> =>
  apiPatch(`/api/console/jobs/${id}`, body);

export const pauseJob = (id: string): Promise<{ job: JobDto }> => apiPost(`/api/console/jobs/${id}/pause`);
export const resumeJob = (id: string): Promise<{ job: JobDto }> => apiPost(`/api/console/jobs/${id}/resume`);
export const closeJob = (id: string): Promise<{ job: JobDto }> => apiPost(`/api/console/jobs/${id}/close`);

export const regenerateToken = (id: string): Promise<{ joinUrl: string }> =>
  apiPost(`/api/console/jobs/${id}/regenerate-token`);

export const getJobQr = (id: string): Promise<{ joinUrl: string }> => apiGet(`/api/console/jobs/${id}/qr`);

export const getJobSummary = (id: string): Promise<JobSummaryResponse> => apiGet(`/api/console/jobs/${id}/summary`);

export const getJobChanges = (id: string, cursor: number): Promise<ChangesResponse> =>
  apiGet(`/api/console/jobs/${id}/changes?cursor=${cursor}`);

export interface EventFilters {
  device?: string;
  scannerName?: string;
  barcode?: string;
  kind?: 'scan' | 'void' | 'correction';
  late?: boolean;
  cursor?: string;
  limit?: number;
}

export function getJobEvents(id: string, filters: EventFilters): Promise<EventsPageResponse> {
  const params = new URLSearchParams();
  if (filters.device) params.set('device', filters.device);
  if (filters.scannerName) params.set('scannerName', filters.scannerName);
  if (filters.barcode) params.set('barcode', filters.barcode);
  if (filters.kind) params.set('kind', filters.kind);
  if (filters.late !== undefined) params.set('late', String(filters.late));
  if (filters.cursor) params.set('cursor', filters.cursor);
  if (filters.limit) params.set('limit', String(filters.limit));
  const qs = params.toString();
  return apiGet(`/api/console/jobs/${id}/events${qs ? `?${qs}` : ''}`);
}

export const getJobDevices = (id: string): Promise<{ devices: JobDeviceRow[] }> =>
  apiGet(`/api/console/jobs/${id}/devices`);

export const revokeDevice = (jobId: string, deviceId: string): Promise<{ ok: true }> =>
  apiPost(`/api/console/jobs/${jobId}/devices/${deviceId}/revoke`);

export const applyLateDecisions = (
  jobId: string,
  eventIds: string[],
  decision: 'accepted' | 'rejected',
): Promise<{ ok: true }> => apiPost(`/api/console/jobs/${jobId}/late-decisions`, { eventIds, decision });

export const applyCorrection = (jobId: string, body: CorrectionBody): Promise<{ ok: true }> =>
  apiPost(`/api/console/jobs/${jobId}/corrections`, body);

export const refreezeJob = (jobId: string): Promise<{ ok: true }> => apiPost(`/api/console/jobs/${jobId}/refreeze`);

export const archiveJob = (jobId: string): Promise<{ ok: true }> => apiPost(`/api/console/jobs/${jobId}/archive`);
export const unarchiveJob = (jobId: string): Promise<{ ok: true }> => apiPost(`/api/console/jobs/${jobId}/unarchive`);

export const deleteJob = (jobId: string, confirmName: string): Promise<{ ok: true }> =>
  apiDelete(`/api/console/jobs/${jobId}`, { confirmName });

export const exportJobSummaryCsv = (jobId: string, jobName: string): Promise<void> =>
  downloadFile(`/api/console/jobs/${jobId}/export/summary.csv`, `${jobName}-summary.csv`);

export const exportJobEventsCsv = (jobId: string, jobName: string): Promise<void> =>
  downloadFile(`/api/console/jobs/${jobId}/export/events.csv`, `${jobName}-events.csv`);

export const getJobShares = (jobId: string): Promise<JobSharesResponse> => apiGet(`/api/console/jobs/${jobId}/shares`);

export const putJobShare = (jobId: string, sub: string, level: ShareLevel): Promise<{ ok: true }> =>
  apiPut(`/api/console/jobs/${jobId}/shares/${encodeURIComponent(sub)}`, { level });

export const deleteJobShare = (jobId: string, sub: string): Promise<{ ok: true }> =>
  apiDelete(`/api/console/jobs/${jobId}/shares/${encodeURIComponent(sub)}`);

export const putGeneralAccess = (jobId: string, level: GeneralAccess): Promise<{ ok: true }> =>
  apiPut(`/api/console/jobs/${jobId}/general-access`, { level });

export const transferJob = (jobId: string, sub: string): Promise<{ ok: true }> =>
  apiPost(`/api/console/jobs/${jobId}/transfer`, { sub });

export const searchUsers = (q: string): Promise<{ users: UserProfile[] }> =>
  apiGet(`/api/console/users?q=${encodeURIComponent(q)}`);
