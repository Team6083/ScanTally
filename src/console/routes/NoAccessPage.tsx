import { Button, ButtonGroup, Center, EmptyState, VStack } from '@chakra-ui/react';
import { LuLock } from 'react-icons/lu';
import { useTranslation } from 'react-i18next';

import { logout } from '../api/auth';

export default function NoAccessPage() {
  const { t } = useTranslation();
  return (
    <Center minH="100vh">
      <EmptyState.Root>
        <EmptyState.Content>
          <EmptyState.Indicator>
            <LuLock />
          </EmptyState.Indicator>
          <VStack textAlign="center">
            <EmptyState.Title>{t('console.noAccess.title')}</EmptyState.Title>
            <EmptyState.Description>{t('console.noAccess.description')}</EmptyState.Description>
          </VStack>
          <ButtonGroup variant="outline">
            <Button onClick={() => void logout()}>{t('console.shell.signOut')}</Button>
          </ButtonGroup>
        </EmptyState.Content>
      </EmptyState.Root>
    </Center>
  );
}
