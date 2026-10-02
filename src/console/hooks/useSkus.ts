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
