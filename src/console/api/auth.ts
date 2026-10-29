import { apiGet, csrfToken } from './client';
import type { MeResponse } from './types';

export const getMe = (): Promise<MeResponse> => apiGet('/api/console/me');

export function goToLogin(): void {
  window.location.href = '/auth/login';
}

export async function logout(): Promise<void> {
  const token = csrfToken();
  const res = await fetch('/auth/logout', {
    method: 'POST',
    credentials: 'include',
    headers: token ? { 'X-CSRF-Token': token } : {},
  });
  const { redirectTo } = (await res.json()) as { redirectTo: string };
  window.location.href = redirectTo;
}
