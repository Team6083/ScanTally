import { useQuery } from '@tanstack/react-query';
import { ApiError } from '../api/client';
import { getMe } from '../api/auth';

export function useSession() {
  return useQuery({
    queryKey: ['me'],
    queryFn: getMe,
    retry: (failureCount, error) => error instanceof ApiError && error.status !== 401 && failureCount < 2,
    staleTime: 60_000,
  });
}
