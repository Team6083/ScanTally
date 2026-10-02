import { describe, expect, it } from 'vitest';
import {
  resolutionKey,
  resolutionMode,
  resolveBarcode,
  resolveDisplayName,
} from '../../src/domain/resolution';

describe('resolutionMode / resolutionKey', () => {
  it('uses norm when the switch is off', () => {
    expect(resolutionMode(false)).toBe('norm');
    expect(resolutionKey('norm', '012345678905', '0012345678905')).toBe('012345678905');
  });

  it('uses ean when the switch is on', () => {
    expect(resolutionMode(true)).toBe('ean');
    expect(resolutionKey('ean', '012345678905', '0012345678905')).toBe('0012345678905');
  });
});

describe('resolveBarcode', () => {
  it('resolves to the single distinct mapped sku', () => {
    const result = resolveBarcode({
      skuRefExists: false,
      key: '012345678905',
      mappingMatches: [{ sku: 'SKU-1', note: 'Blue pen' }],
    });
    expect(result).toEqual({ kind: 'resolved', sku: 'SKU-1', mappingNote: 'Blue pen' });
  });

  it('is ambiguous when more than one distinct sku maps to the key', () => {
    const result = resolveBarcode({
      skuRefExists: false,
      key: '0012345678905',
      mappingMatches: [
        { sku: 'SKU-1', note: null },
        { sku: 'SKU-2', note: null },
      ],
    });
    expect(result).toEqual({ kind: 'unknown', reason: 'ambiguous' });
  });

  it('is not ambiguous when multiple mapping rows agree on the same sku', () => {
    const result = resolveBarcode({
      skuRefExists: false,
      key: '0012345678905',
      mappingMatches: [
        { sku: 'SKU-1', note: 'a' },
        { sku: 'SKU-1', note: 'b' },
      ],
    });
    expect(result.kind).toBe('resolved');
  });

  it('falls back to an exact sku_refs match when there is no mapping', () => {
    const result = resolveBarcode({ skuRefExists: true, key: 'SKU-00123', mappingMatches: [] });
    expect(result).toEqual({ kind: 'resolved', sku: 'SKU-00123', mappingNote: null });
  });

  it('is unmapped when neither a mapping nor a sku_refs match exists', () => {
    const result = resolveBarcode({ skuRefExists: false, key: 'nope', mappingMatches: [] });
    expect(result).toEqual({ kind: 'unknown', reason: 'unmapped' });
  });

  it('prefers the mapping match over a coincidental sku_refs match', () => {
    const result = resolveBarcode({
      skuRefExists: true,
      key: 'SKU-00123',
      mappingMatches: [{ sku: 'SKU-OTHER', note: null }],
    });
    expect(result).toEqual({ kind: 'resolved', sku: 'SKU-OTHER', mappingNote: null });
  });
});

describe('resolveDisplayName', () => {
  it('prefers the sku_refs name', () => {
    expect(resolveDisplayName({ skuRefName: 'Blue pen', mappingNote: 'note' })).toBe('Blue pen');
  });

  it('falls back to the mapping note', () => {
    expect(resolveDisplayName({ skuRefName: null, mappingNote: 'note' })).toBe('note');
  });

  it('falls back to empty string', () => {
    expect(resolveDisplayName({ skuRefName: null, mappingNote: null })).toBe('');
  });
});
