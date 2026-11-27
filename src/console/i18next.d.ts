import 'i18next';
import type { ConsoleMessages } from '../shared/i18n/locales';

// Makes t() / <Trans> reject any key that is not in the English catalog (so `tsc` catches typos
// and missing keys). The `en` catalog is the source of truth for the key set.
declare module 'i18next' {
  interface CustomTypeOptions {
    defaultNS: 'translation';
    resources: { translation: ConsoleMessages };
  }
}
