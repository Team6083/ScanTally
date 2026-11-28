import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';
import { DEFAULT_LOCALE, LOCALE_NAMES, consoleCatalogs } from '../shared/i18n/locales';
import { browserLanguages, resolveLocale } from '../shared/i18n/resolve';

export const LOCALE_STORAGE_KEY = 'scantally.console.locale';

export const AVAILABLE_LOCALES = Object.keys(consoleCatalogs);

export function localeLabel(code: string): string {
  return (LOCALE_NAMES as Record<string, string>)[code] ?? code;
}

function readStoredLocale(): string | null {
  try {
    return window.localStorage.getItem(LOCALE_STORAGE_KEY);
  } catch {
    return null;
  }
}

function storeLocale(locale: string): void {
  try {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    // Storage can be blocked (private mode); the choice then lasts for this page load only.
  }
}

/** Stored choice, else the browser's languages, else English. */
export function detectLocale(): string {
  return resolveLocale([readStoredLocale(), ...browserLanguages()], AVAILABLE_LOCALES, DEFAULT_LOCALE);
}

/** Changes the UI language and remembers it. Unknown codes are ignored. */
export async function changeLocale(code: string): Promise<void> {
  if (!AVAILABLE_LOCALES.includes(code)) return;
  storeLocale(code);
  await i18next.changeLanguage(code);
}

const resources = Object.fromEntries(Object.entries(consoleCatalogs).map(([code, catalog]) => [code, { translation: catalog }]));

void i18next.use(initReactI18next).init({
  resources,
  lng: detectLocale(),
  fallbackLng: DEFAULT_LOCALE,
  initAsync: false,
  // Catalogs use single-brace placeholders ({name}), shared with the scanner's tiny runtime.
  interpolation: { prefix: '{', suffix: '}', escapeValue: false },
  returnNull: false,
});

i18next.on('languageChanged', (lng) => {
  document.documentElement.lang = lng;
});
document.documentElement.lang = i18next.language;

export default i18next;
