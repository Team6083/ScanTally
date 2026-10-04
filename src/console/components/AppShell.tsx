import { Outlet, Link as RouterLink, useLocation } from 'react-router-dom';
import {
  Avatar,
  Box,
  Button,
  Container,
  Drawer,
  Flex,
  Heading,
  HStack,
  Icon,
  IconButton,
  Menu,
  Portal,
  Separator,
  Stack,
  Text,
} from '@chakra-ui/react';
import { useState } from 'react';
import { LuLogOut, LuMenu, LuPackageSearch, LuSettings, LuTags, LuWarehouse } from 'react-icons/lu';
import { ColorModeButton } from './ui/color-mode';
import { useSession } from '../hooks/useSession';
import { logout } from '../api/auth';

const LINKS = [
  { to: '/jobs', label: 'Jobs', icon: LuWarehouse, adminOnly: false },
  { to: '/mappings', label: 'Global mappings', icon: LuTags, adminOnly: false },
  { to: '/skus', label: 'SKU reference', icon: LuPackageSearch, adminOnly: false },
  { to: '/settings', label: 'Settings', icon: LuSettings, adminOnly: true },
];

export default function AppShell() {
  const { data: session } = useSession();
  const location = useLocation();
  const [drawerOpen, setDrawerOpen] = useState(false);

  const links = LINKS.filter((l) => !l.adminOnly || session?.isAdmin);

  return (
    <>
      <Box as="header" borderBottomWidth="1px" mb={6}>
        <Container maxW="6xl" py={3}>
          <Flex align="center" justify="space-between">
            <Heading size="md" asChild>
              <RouterLink to="/jobs">ScanTally</RouterLink>
            </Heading>

            <HStack gap={1}>
              <HStack hideBelow="sm" gap={1}>
                {links.map((link) => (
                  <Button
                    key={link.to}
                    asChild
                    size="sm"
                    variant={location.pathname.startsWith(link.to) ? 'subtle' : 'ghost'}
                  >
                    <RouterLink to={link.to}>
                      <Icon>
                        <link.icon />
                      </Icon>
                      {link.label}
                    </RouterLink>
                  </Button>
                ))}
              </HStack>

              <ColorModeButton />

              {session && (
                <Menu.Root>
                  <Menu.Trigger asChild>
                    <Box cursor="pointer" ml={1}>
                      <Avatar.Root size="sm">
                        <Avatar.Fallback name={session.name} />
                        <Avatar.Image
                          src={session.photoUrl}
                          referrerPolicy="no-referrer"
                          crossOrigin="anonymous"
                          loading="lazy"
                        />
                      </Avatar.Root>
                    </Box>
                  </Menu.Trigger>
                  <Portal>
                    <Menu.Positioner>
                      <Menu.Content>
                        <Menu.ItemGroup>
                          <Menu.ItemGroupLabel>{session.name}</Menu.ItemGroupLabel>
                          <Menu.Item value="signout" onClick={() => void logout()}>
                            <Icon>
                              <LuLogOut />
                            </Icon>
                            Sign out
                          </Menu.Item>
                        </Menu.ItemGroup>
                      </Menu.Content>
                    </Menu.Positioner>
                  </Portal>
                </Menu.Root>
              )}

              <IconButton hideFrom="sm" size="sm" variant="ghost" aria-label="Open menu" onClick={() => setDrawerOpen(true)}>
                <LuMenu />
              </IconButton>
            </HStack>
          </Flex>
        </Container>
      </Box>

      <Drawer.Root open={drawerOpen} onOpenChange={(d) => setDrawerOpen(d.open)} placement="start" size="xs">
        <Portal>
          <Drawer.Backdrop />
          <Drawer.Positioner>
            <Drawer.Content>
              <Drawer.Header>
                <Drawer.Title>Menu</Drawer.Title>
              </Drawer.Header>
              <Drawer.Body>
                <Separator mb={4} />
                <Stack gap={1}>
                  {links.map((link) => (
                    <Button key={link.to} asChild variant="ghost" justifyContent="flex-start" onClick={() => setDrawerOpen(false)}>
                      <RouterLink to={link.to}>
                        <Icon>
                          <link.icon />
                        </Icon>
                        {link.label}
                      </RouterLink>
                    </Button>
                  ))}
                </Stack>
              </Drawer.Body>
            </Drawer.Content>
          </Drawer.Positioner>
        </Portal>
      </Drawer.Root>

      <Container maxW="6xl" pb={12}>
        <Outlet />
      </Container>

      <Box as="footer" py={6}>
        <Container maxW="6xl">
          <Text fontSize="xs" color="fg.muted" textAlign="center">
            ScanTally
          </Text>
        </Container>
      </Box>
    </>
  );
}
