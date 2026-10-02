import { Center, Heading, Stack, Text } from '@chakra-ui/react';

export default function NoAccessPage() {
  return (
    <Center minH="100vh">
      <Stack gap={2} textAlign="center">
        <Heading size="lg">No access</Heading>
        <Text color="fg.muted">Your account doesn't have the inventory-member role yet. Ask an admin to grant access.</Text>
      </Stack>
    </Center>
  );
}
