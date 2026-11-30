import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Box, Center, Spinner } from '@chakra-ui/react';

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

/**
 * Renders loading/error/empty states for a react-query result, else the children.
 *
 * Pass `hasData` when the query may already hold data: a failed background refetch (e.g. after
 * the job-changes poll invalidates it) then shows the error above the last good data instead of
 * replacing the whole view.
 */
export function QueryState(props: {
  isLoading: boolean;
  error: unknown;
  hasData?: boolean;
  children: ReactNode;
}) {
  if (props.isLoading) return <LoadingState />;
  if (props.error && props.hasData) {
    return (
      <>
        <Box mb={4}>
          <ErrorState error={props.error} />
        </Box>
        {props.children}
      </>
    );
  }
  if (props.error) return <ErrorState error={props.error} />;
  return <>{props.children}</>;
}
