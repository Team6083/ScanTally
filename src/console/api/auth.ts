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
  if (!res.ok) {
    // Typically a missing or stale CSRF cookie; the session is still active, so stay put.
    window.alert('Sign out failed. Reload the page and try again, or clear this site\'s cookies.');
    return;
  }
  const { redirectTo } = (await res.json()) as { redirectTo: string };
  window.location.href = redirectTo;
}
