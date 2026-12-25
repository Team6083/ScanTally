import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import * as api from '../api/skus';

export const useSkusList = (search: string) =>
  useQuery({ queryKey: ['skus', search], queryFn: () => api.listSkus(search || undefined) });

export function useCommitSkusImport() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (csvText: string) => api.importSkusCommit(csvText),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['skus'] }),
  });
}

/** What partbook would change. Always stale, so it is read anew each time the dialog opens (`enabled` turns true). */
export const usePartbookSkusPreview = (enabled: boolean) =>
  useQuery({ queryKey: ['partbookSkus'], queryFn: api.previewPartbookSkus, enabled, retry: false, staleTime: 0, refetchOnReconnect: false });

export function useCommitPartbookSkus() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (csvText: string) => api.mergeSkusCommit(csvText),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['skus'] }),
  });
}
