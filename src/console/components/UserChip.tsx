import { Avatar, HStack, Text } from '@chakra-ui/react';

/** A person's avatar and name, as shown for owners and shares. */
export default function UserChip(props: { name: string; photoUrl?: string | null; suffix?: string }) {
  const { name, photoUrl, suffix } = props;
  return (
    <HStack gap={2}>
      <Avatar.Root size="xs">
        <Avatar.Fallback name={name} />
        {photoUrl && <Avatar.Image src={photoUrl} />}
      </Avatar.Root>
      <Text as="span">
        {name}
        {suffix ? ` ${suffix}` : ''}
      </Text>
    </HStack>
  );
}
