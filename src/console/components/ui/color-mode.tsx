import type { IconButtonProps } from '@chakra-ui/react';
import { ClientOnly, IconButton, Skeleton } from '@chakra-ui/react';
import { ThemeProvider, useTheme } from 'next-themes';
import type { ThemeProviderProps } from 'next-themes';
import { forwardRef } from 'react';
import { useTranslation } from 'react-i18next';
import { LuMoon, LuSun } from 'react-icons/lu';

export function ColorModeProvider(props: ThemeProviderProps) {
  return <ThemeProvider attribute="class" disableTransitionOnChange {...props} />;
}

export type ColorMode = 'light' | 'dark';

export function useColorMode(): { colorMode: ColorMode; toggleColorMode: () => void } {
  const { resolvedTheme, setTheme, forcedTheme } = useTheme();
  const colorMode = (forcedTheme || resolvedTheme) as ColorMode;
  return {
    colorMode,
    toggleColorMode: () => setTheme(resolvedTheme === 'dark' ? 'light' : 'dark'),
  };
}

function ColorModeIcon() {
  const { colorMode } = useColorMode();
  return colorMode === 'dark' ? <LuMoon /> : <LuSun />;
}

export const ColorModeButton = forwardRef<HTMLButtonElement, Omit<IconButtonProps, 'aria-label'>>(
  function ColorModeButton(props, ref) {
    const { toggleColorMode } = useColorMode();
    const { t } = useTranslation();
    return (
      <ClientOnly fallback={<Skeleton boxSize="9" />}>
        <IconButton onClick={toggleColorMode} variant="ghost" aria-label={t('console.shell.toggleColorMode')} size="sm" ref={ref} {...props}>
          <ColorModeIcon />
        </IconButton>
      </ClientOnly>
    );
  },
);
