import type { ReactNode } from 'react';
import { Heading, HStack, Stack, Text } from '@chakra-ui/react';

export default function PageHeader(props: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode }) {
  const { title, subtitle, actions } = props;
  return (
    <HStack justify="space-between" align="flex-start" mb={6} flexWrap="wrap" gap={3}>
      <Stack gap={0}>
        <Heading size="lg">{title}</Heading>
        {subtitle && (
          <Text color="fg.muted" fontSize="sm">
            {subtitle}
          </Text>
        )}
      </Stack>
      {actions && <HStack>{actions}</HStack>}
    </HStack>
  );
}
