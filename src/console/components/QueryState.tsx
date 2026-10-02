import type { ReactNode } from 'react';
import { Alert, Center, Spinner } from '@chakra-ui/react';
import { ApiError } from '../api/client';

export function LoadingState() {
  return (
    <Center py={16}>
      <Spinner size="lg" />
    </Center>
  );
}

export function ErrorState({ error }: { error: unknown }) {
  const message = error instanceof ApiError ? error.message : error instanceof Error ? error.message : 'Something went wrong';
  return (
    <Alert.Root status="error">
      <Alert.Indicator />
      <Alert.Title>{message}</Alert.Title>
    </Alert.Root>
  );
}

/** Renders loading/error/empty states for a react-query result, else the children. */
export function QueryState(props: {
  isLoading: boolean;
  error: unknown;
  children: ReactNode;
}) {
  if (props.isLoading) return <LoadingState />;
  if (props.error) return <ErrorState error={props.error} />;
  return <>{props.children}</>;
}
