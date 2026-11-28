import { NativeSelect } from '@chakra-ui/react';
import { useTranslation } from 'react-i18next';
import { AVAILABLE_LOCALES, changeLocale, localeLabel } from '../i18n';

/** Language switch. Lists every catalog registered in src/shared/i18n/locales.ts. */
export default function LocaleSelect() {
  const { t, i18n } = useTranslation();

  return (
    <NativeSelect.Root size="xs" width="auto">
      <NativeSelect.Field
        aria-label={t('console.shell.language')}
        value={i18n.resolvedLanguage ?? i18n.language}
        onChange={(e) => void changeLocale(e.target.value)}
      >
        {AVAILABLE_LOCALES.map((code) => (
          <option key={code} value={code}>
            {localeLabel(code)}
          </option>
        ))}
      </NativeSelect.Field>
      <NativeSelect.Indicator />
    </NativeSelect.Root>
  );
}
