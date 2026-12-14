import { useTranslation } from 'react-i18next';
import { Alert, Button, Code, HStack } from '@chakra-ui/react';

/**
 * Shown by the mapping editors when a conversion rule rewrites the barcode: mappings match converted
 * codes, so the mapping for the entered barcode would never be used. `saved` words it for after the save.
 */
export default function ConversionHint({ code, saved, onUse }: { code: string; saved?: boolean; onUse?: () => void }) {
  const { t } = useTranslation();
  return (
    <Alert.Root status={saved ? 'warning' : 'info'} size="sm">
      <Alert.Indicator />
      <Alert.Content>
        <HStack justify="space-between" gap={3} wrap="wrap">
          <Alert.Description>{t(saved ? 'console.convertHint.savedText' : 'console.convertHint.text', { code })}</Alert.Description>
          {onUse && (
            <Button size="xs" variant="outline" onClick={onUse}>
              {t('console.convertHint.use', { code })}
            </Button>
          )}
        </HStack>
      </Alert.Content>
    </Alert.Root>
  );
}

export function MonoCode({ children }: { children: string }) {
  return <Code fontSize="xs">{children}</Code>;
}
