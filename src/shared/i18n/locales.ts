/**
 * Locale registry. To add a language (e.g. zh-TW):
 *   1. Copy src/shared/i18n/en.ts to src/shared/i18n/<locale>.ts and translate the values
 *      (keep every key, including the `_one` / `_other` plural variants your language needs).
 *   2. Register it below: one `import * as` line and one entry in each of the two maps, and add
 *      its native name to LOCALE_NAMES.
 *
 * The scanner and the console read different maps so the scanner bundle never contains the
 * (much larger) console catalog.
 */
import * as en from './en';

/** Catalogs bundled into the scanner page: shared + scanner namespaces only. */
export const scannerCatalogs = {
  en: { common: en.common, scanner: en.scanner },
};

/** Catalogs for the admin console: shared + console namespaces. */
export const consoleCatalogs = {
  en: { common: en.common, console: en.consoleNs },
};

/** Native display names for the console's language switch. */
export const LOCALE_NAMES: Record<keyof typeof consoleCatalogs, string> = {
  en: 'English',
};

export const DEFAULT_LOCALE = 'en';

export type ScannerMessages = (typeof scannerCatalogs)['en'];
export type ConsoleMessages = (typeof consoleCatalogs)['en'];
