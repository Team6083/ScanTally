import { useQuery } from '@tanstack/react-query';
import { lookupPart } from '../api/partLookup';

/** Manual lookup (refetch() runs it): each call can hit several store sites, so it never runs on its own. */
export const usePartLookup = (barcode: string) =>
  useQuery({
    queryKey: ['partLookup', barcode],
    queryFn: () => lookupPart(barcode),
    enabled: false,
    retry: false,
    staleTime: 10 * 60 * 1000,
  });
