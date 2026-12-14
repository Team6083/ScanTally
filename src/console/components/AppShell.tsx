import { useTranslation } from 'react-i18next';
import { Outlet, Link as RouterLink, useLocation } from 'react-router-dom';

import { Menu } from '@chakra-ui/react';
import { LuPackageSearch, LuRegex, LuSettings, LuTags, LuWarehouse } from 'react-icons/lu';
import { AccountMenu, LanguageMenu, SignOutMenuItem, AppShell as UiAppShell } from '@team6083/ui';

import { logout } from '../api/auth';
import { useSession } from '../hooks/useSession';
import { AVAILABLE_LOCALES, changeLocale, localeLabel } from '../i18n';

const LINKS = [
  { to: '/jobs', labelKey: 'console.shell.nav.jobs', icon: LuWarehouse, adminOnly: false },
  { to: '/mappings', labelKey: 'console.shell.nav.mappings', icon: LuTags, adminOnly: false },
  { to: '/conversion-rules', labelKey: 'console.shell.nav.conversionRules', icon: LuRegex, adminOnly: false },
  { to: '/skus', labelKey: 'console.shell.nav.skus', icon: LuPackageSearch, adminOnly: false },
  { to: '/settings', labelKey: 'console.shell.nav.settings', icon: LuSettings, adminOnly: true },
] as const;

export default function AppShell() {
  const { t, i18n } = useTranslation();
  const { data: session } = useSession();
  const location = useLocation();

  const links = LINKS.filter((l) => !l.adminOnly || session?.isAdmin);

  const languages = AVAILABLE_LOCALES.map((code) => ({
    value: code,
    label: localeLabel(code),
  }));

  return (
    <UiAppShell
      appName="ScanTally"
      nav={links.map((link) => ({
        href: link.to,
        label: t(link.labelKey),
        icon: <link.icon />,
        active: location.pathname.startsWith(link.to),
      }))}
      renderLink={(href, children) => (<RouterLink to={href}>{children}</RouterLink>)}
      account={session ? (
        <AccountMenu name={session.name} image={session.photoUrl}>
          <LanguageMenu languages={languages} value={i18n.language} onChange={(locale) => void changeLocale(locale)} />
          <Menu.Separator />
          <SignOutMenuItem onSelect={() => void logout()} />
        </AccountMenu>) : null}
    >
      <Outlet />
    </ UiAppShell>
  );
}
