import { useTranslation } from 'react-i18next';

import { Button } from '@chakra-ui/react';
import { AppOutdatedBanner, NoAccessPage as UiNoAccessPage } from '@team6083/ui';

import { logout } from '../api/auth';

export default function NoAccessPage() {
  const { t } = useTranslation();

  // Outside AppShell, so render the outdated-app banner here.
  return (<>
    <AppOutdatedBanner />
    <UiNoAccessPage
      actions={<Button onClick={() => void logout()}>{t('console.shell.signOut')}</Button>}
    />
  </>);
}
