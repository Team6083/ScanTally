import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import * as api from '../api/mappings';
import type { MappingCreateBody, MappingUpdateBody } from '../api/types';

export const useMappingsList = (search: string) =>
  useQuery({ queryKey: ['mappings', search], queryFn: () => api.listMappings(search || undefined) });

function useInvalidateMappings() {
  const qc = useQueryClient();
  return () => void qc.invalidateQueries({ queryKey: ['mappings'] });
}

export function useCreateMapping() {
  const invalidate = useInvalidateMappings();
  return useMutation({ mutationFn: (body: MappingCreateBody) => api.createMapping(body), onSuccess: invalidate });
}

export function useUpdateMapping() {
  const invalidate = useInvalidateMappings();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: MappingUpdateBody }) => api.updateMapping(id, body),
    onSuccess: invalidate,
  });
}

export function useDeleteMapping() {
  const invalidate = useInvalidateMappings();
  return useMutation({ mutationFn: (id: string) => api.deleteMapping(id), onSuccess: invalidate });
}

export function useCommitMappingsImport() {
  const invalidate = useInvalidateMappings();
  return useMutation({ mutationFn: (csvText: string) => api.importMappingsCommit(csvText), onSuccess: invalidate });
}
