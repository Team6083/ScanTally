import { Button, Center, Heading, Stack, Text } from '@chakra-ui/react';
import { logout } from '../api/auth';

export default function NoAccessPage() {
  return (
    <Center minH="100vh">
      <Stack gap={4} textAlign="center" align="center">
        <Heading size="lg">No access</Heading>
        <Text color="fg.muted">
          Your account doesn't have a ScanTally role yet. Ask an admin to grant access, then sign out and sign in again.
        </Text>
        <Button variant="outline" onClick={() => void logout()}>
          Sign out
        </Button>
      </Stack>
    </Center>
  );
}
