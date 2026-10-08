import { Button, ButtonGroup, Center, EmptyState, VStack } from '@chakra-ui/react';
import { LuLock } from 'react-icons/lu';

import { logout } from '../api/auth';

export default function NoAccessPage() {
  return (
    <Center minH="100vh">
      <EmptyState.Root>
        <EmptyState.Content>
          <EmptyState.Indicator>
            <LuLock />
          </EmptyState.Indicator>
          <VStack textAlign="center">
            <EmptyState.Title>No access</EmptyState.Title>
            <EmptyState.Description>
              Your account doesn't have a ScanTally role yet. Ask an admin to grant access, then sign out and sign in again.
            </EmptyState.Description>
          </VStack>
          <ButtonGroup variant="outline">
            <Button onClick={() => void logout()}>Sign out</Button>
          </ButtonGroup>
        </EmptyState.Content>
      </EmptyState.Root>
    </Center>
  );
}
