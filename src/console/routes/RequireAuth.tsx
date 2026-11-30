import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, Outlet } from 'react-router-dom';
import { Center, Spinner } from '@chakra-ui/react';
import { AppOutdatedBanner } from '@team6083/ui';
import { useSession } from '../hooks/useSession';
import { ApiError } from '../api/client';
import { goToLogin } from '../api/auth';

export default function RequireAuth() {
  const { t } = useTranslation();
  const { data: session, isLoading, error } = useSession();

  const unauthenticated = error instanceof ApiError && error.status === 401;

  useEffect(() => {
    if (unauthenticated) goToLogin();
  }, [unauthenticated]);

  if (isLoading || unauthenticated) {
    return (
      <>
        <AppOutdatedBanner />
        <Center minH="60vh">
          <Spinner size="lg" />
        </Center>
      </>
    );
  }

  if (error) {
    // AppShell (which renders the outdated-app banner) isn't mounted on these screens; a 503
    // here is typically mid-deploy, exactly when the reload prompt matters.
    return (
      <>
        <AppOutdatedBanner />
        <Center minH="60vh">
          {error instanceof ApiError && error.status === 503
            ? t('console.errors.sessionUnavailable', { message: error.message })
            : t('console.errors.sessionLoadFailed')}
        </Center>
      </>
    );
  }

  if (session && !session.isMember) {
    return <Navigate to="/no-access" replace />;
  }

  return <Outlet />;
}
