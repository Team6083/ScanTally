import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getSettings, putSettings } from '../api/settings';

export const useSettings = () => useQuery({ queryKey: ['settings'], queryFn: getSettings });

export function usePutSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (locationPrefix: string) => putSettings(locationPrefix),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['settings'] }),
  });
}
