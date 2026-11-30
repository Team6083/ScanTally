import { useTranslation } from 'react-i18next';

import { Button } from '@chakra-ui/react';
import { NoAccessPage as UiNoAccessPage } from '@team6083/ui';

import { logout } from '../api/auth';

export default function NoAccessPage() {
  const { t } = useTranslation();

  return (<UiNoAccessPage
    actions={<Button onClick={() => void logout()}>{t('console.shell.signOut')}</Button>}
  />);
}
