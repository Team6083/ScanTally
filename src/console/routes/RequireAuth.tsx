import { useEffect } from 'react';
import { Navigate, Outlet } from 'react-router-dom';
import { Center, Spinner } from '@chakra-ui/react';
import { useSession } from '../hooks/useSession';
import { ApiError } from '../api/client';
import { goToLogin } from '../api/auth';

export default function RequireAuth() {
  const { data: session, isLoading, error } = useSession();

  const unauthenticated = error instanceof ApiError && error.status === 401;

  useEffect(() => {
    if (unauthenticated) goToLogin();
  }, [unauthenticated]);

  if (isLoading || unauthenticated) {
    return (
      <Center minH="60vh">
        <Spinner size="lg" />
      </Center>
    );
  }

  if (error) {
    return (
      <Center minH="60vh">
        {error instanceof ApiError && error.status === 503
          ? `${error.message} Your session is kept; reload in a moment.`
          : 'Failed to load your session. Try reloading the page.'}
      </Center>
    );
  }

  if (session && !session.isMember) {
    return <Navigate to="/no-access" replace />;
  }

  return <Outlet />;
}
