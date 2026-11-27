import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Center, Spinner } from '@chakra-ui/react';

export function LoadingState() {
  return (
    <Center py={16}>
      <Spinner size="lg" />
    </Center>
  );
}

export function ErrorState({ error }: { error: unknown }) {
  const { t } = useTranslation();
  // ApiError / Error messages come from the server (or the network layer) and are shown as-is.
  const message = error instanceof Error ? error.message : t('console.errors.generic');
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
