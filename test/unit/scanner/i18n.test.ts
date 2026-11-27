import { beforeEach, describe, expect, it } from 'vitest';
import { getLocale, initI18n, t } from '../../../src/scanner/i18n';
import { scannerCatalogs } from '../../../src/shared/i18n/locales';

describe('scanner t()', () => {
  beforeEach(() => initI18n(['en-US']));

  it('selects English for en-* and unknown locales', () => {
    expect(getLocale()).toBe('en');
    initI18n(['fr-FR']);
    expect(getLocale()).toBe('en');
  });

  it('returns catalog text, including the shared namespace', () => {
    expect(t('scanner.feedback.prompt')).toBe('Scan a barcode to begin');
    expect(t('common.cancel')).toBe('Cancel');
  });

  it('interpolates {name} params and leaves unknown placeholders intact', () => {
    expect(t('scanner.recent.queued', { barcode: 'ABC' })).toBe('ABC (queued)');
    expect(t('scanner.feedback.knownDetail', { qty: 3, total: 10 })).toBe('Qty +3 · Total 10');
    expect(t('scanner.sync.pending', { cnt: 1 })).toBe('{count} pending');
  });

  it('picks _one/_other plural variants from count', () => {
    const ns = scannerCatalogs.en.scanner as unknown as Record<string, string>;
    ns.demo_one = '{count} item';
    ns.demo_other = '{count} items';
    try {
      expect(t('scanner.demo' as never, { count: 1 })).toBe('1 item');
      expect(t('scanner.demo' as never, { count: 2 })).toBe('2 items');
      expect(t('scanner.demo' as never, { count: 0 })).toBe('0 items');
    } finally {
      delete ns.demo_one;
      delete ns.demo_other;
    }
  });

  it('falls back to the key itself for an unknown key', () => {
    expect(t('scanner.nope' as never)).toBe('scanner.nope');
  });

  it('keeps wording identical to the pre-i18n strings', () => {
    expect(t('scanner.rejectedSession')).toBe('This scanner session is no longer valid. Please scan a new QR code to continue.');
    expect(t('scanner.recent.void', { barcode: 'X' })).toBe('Void — X');
    expect(t('scanner.sync.withFailed', { base: '2 pending', failed: 1 })).toBe('2 pending · 1 failed');
  });
});
