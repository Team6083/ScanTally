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
import { useTranslation } from 'react-i18next';
import { LuLogOut, LuMenu, LuPackageSearch, LuSettings, LuTags, LuWarehouse } from 'react-icons/lu';
import { ColorModeButton } from './ui/color-mode';
import LocaleSelect from './LocaleSelect';
import { useSession } from '../hooks/useSession';
import { logout } from '../api/auth';

const LINKS = [
  { to: '/jobs', labelKey: 'console.shell.nav.jobs', icon: LuWarehouse, adminOnly: false },
  { to: '/mappings', labelKey: 'console.shell.nav.mappings', icon: LuTags, adminOnly: false },
  { to: '/skus', labelKey: 'console.shell.nav.skus', icon: LuPackageSearch, adminOnly: false },
  { to: '/settings', labelKey: 'console.shell.nav.settings', icon: LuSettings, adminOnly: true },
] as const;

export default function AppShell() {
  const { t } = useTranslation();
  const { data: session } = useSession();
  const location = useLocation();
  const [drawerOpen, setDrawerOpen] = useState(false);

  const links = LINKS.filter((l) => !l.adminOnly || session?.isAdmin);

  return (
    <>
      <Box as="header" borderBottomWidth="1px" mb={6}>
        <Container maxW="6xl" py={3}>
          <Flex align="center" justify="space-between">
            <Heading size="xl" asChild>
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
                      {t(link.labelKey)}
                    </RouterLink>
                  </Button>
                ))}
              </HStack>

              <HStack hideBelow="sm">
                <LocaleSelect />
              </HStack>

              <ColorModeButton />

              {session && (
                <Menu.Root>
                  <Menu.Trigger asChild>
                    <Box cursor="pointer" ml={1}>
                      <Avatar.Root size="sm">
                        <Avatar.Fallback name={session.name} />
                        <Avatar.Image src={session.photoUrl} referrerPolicy="no-referrer" crossOrigin="anonymous" />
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
                            {t('console.shell.signOut')}
                          </Menu.Item>
                        </Menu.ItemGroup>
                      </Menu.Content>
                    </Menu.Positioner>
                  </Portal>
                </Menu.Root>
              )}

              <IconButton hideFrom="sm" size="sm" variant="ghost" aria-label={t('console.shell.openMenu')} onClick={() => setDrawerOpen(true)}>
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
                <Drawer.Title>{t('console.shell.menu')}</Drawer.Title>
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
                        {t(link.labelKey)}
                      </RouterLink>
                    </Button>
                  ))}
                </Stack>
                <Separator my={4} />
                <LocaleSelect />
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
