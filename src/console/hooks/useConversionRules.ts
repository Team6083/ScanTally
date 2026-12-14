import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import * as api from '../api/conversionRules';
import type { ConversionRuleCreateBody, ConversionRuleImportBody, ConversionRulePatchBody, DraftConversionRule } from '../api/types';

const KEY = ['conversion-rules'] as const;

export const useConversionRulesList = () => useQuery({ queryKey: KEY, queryFn: api.listConversionRules });

/** Rule changes move every open job's summary and events as well as the list. */
function useInvalidate() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: KEY });
    void qc.invalidateQueries({ queryKey: ['job'] });
    void qc.invalidateQueries({ queryKey: ['jobs'] });
  };
}

export function useCreateConversionRule() {
  const invalidate = useInvalidate();
  return useMutation({ mutationFn: (body: ConversionRuleCreateBody) => api.createConversionRule(body), onSuccess: invalidate });
}

export function usePatchConversionRule() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: ConversionRulePatchBody }) => api.patchConversionRule(id, body),
    onSuccess: invalidate,
  });
}

export function useDeleteConversionRule() {
  const invalidate = useInvalidate();
  return useMutation({ mutationFn: (id: string) => api.deleteConversionRule(id), onSuccess: invalidate });
}

export function useReorderConversionRules() {
  const invalidate = useInvalidate();
  // A 409 rules_changed also needs the list reloaded, so refresh on failure too.
  return useMutation({ mutationFn: (ids: string[]) => api.reorderConversionRules(ids), onSettled: invalidate });
}

export function useCommitConversionImport() {
  const invalidate = useInvalidate();
  return useMutation({ mutationFn: (body: ConversionRuleImportBody) => api.commitConversionImport(body), onSuccess: invalidate });
}

export const useTestConversionRules = () =>
  useMutation({ mutationFn: ({ samples, rules }: { samples: string[]; rules?: DraftConversionRule[] }) => api.testConversionRules(samples, rules) });

/** Impact of a would-be rule set; never cached, since open jobs keep changing underneath it. */
export const useConversionImpact = (rules: DraftConversionRule[] | null) =>
  useQuery({
    queryKey: [...KEY, 'impact', rules],
    queryFn: () => api.impactOfConversionRules(rules ?? []),
    enabled: rules !== null,
    gcTime: 0,
    staleTime: 0,
    retry: false,
  });

export function useDebounced<T>(value: T, ms: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return debounced;
}

/** The code the rules rewrite `barcode` to (while the user types), or null when no rule changes it. */
export function useConvertedBarcode(barcode: string, jobId?: string): string | null {
  const typed = barcode.trim();
  const debounced = useDebounced(typed, 400);
  const { data } = useQuery({
    queryKey: [...KEY, 'convert', jobId ?? null, debounced],
    queryFn: () => api.convertBarcodes([debounced], jobId),
    enabled: debounced !== '',
    staleTime: 30_000,
    retry: false,
  });
  // Hide a hint computed for text the user has since changed.
  return typed === debounced ? (data?.results[0]?.convertedBarcode ?? null) : null;
}
