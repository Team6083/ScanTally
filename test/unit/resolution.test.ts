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
  const none = { jobMappingMatches: [], globalMappingMatches: [] };

  it('resolves to the single distinct global sku', () => {
    const result = resolveBarcode({
      ...none,
      skuRefExists: false,
      key: '012345678905',
      globalMappingMatches: [{ sku: 'SKU-1', note: 'Blue pen' }],
    });
    expect(result).toEqual({ kind: 'resolved', sku: 'SKU-1', mappingNote: 'Blue pen', source: 'global_mapping' });
  });

  it('resolves a job mapping with the job_mapping source', () => {
    const result = resolveBarcode({
      ...none,
      skuRefExists: false,
      key: '012345678905',
      jobMappingMatches: [{ sku: 'SKU-J', note: null }],
    });
    expect(result).toEqual({ kind: 'resolved', sku: 'SKU-J', mappingNote: null, source: 'job_mapping' });
  });

  it('lets a job mapping override a global mapping to a different sku', () => {
    const result = resolveBarcode({
      skuRefExists: false,
      key: '012345678905',
      jobMappingMatches: [{ sku: 'SKU-J', note: null }],
      globalMappingMatches: [{ sku: 'SKU-G', note: null }],
    });
    expect(result).toMatchObject({ kind: 'resolved', sku: 'SKU-J', source: 'job_mapping' });
  });

  it('is ambiguous when more than one distinct sku maps within the global layer', () => {
    const result = resolveBarcode({
      ...none,
      skuRefExists: false,
      key: '0012345678905',
      globalMappingMatches: [
        { sku: 'SKU-1', note: null },
        { sku: 'SKU-2', note: null },
      ],
    });
    expect(result).toEqual({ kind: 'unknown', reason: 'ambiguous' });
  });

  it('an ambiguous job layer stops resolution and never falls through to global', () => {
    const result = resolveBarcode({
      skuRefExists: true,
      key: '0012345678905',
      jobMappingMatches: [
        { sku: 'SKU-1', note: null },
        { sku: 'SKU-2', note: null },
      ],
      globalMappingMatches: [{ sku: 'SKU-G', note: null }],
    });
    expect(result).toEqual({ kind: 'unknown', reason: 'ambiguous' });
  });

  it('an ambiguous global layer does not fall through to the sku list', () => {
    const result = resolveBarcode({
      ...none,
      skuRefExists: true,
      key: 'SKU-00123',
      globalMappingMatches: [
        { sku: 'SKU-1', note: null },
        { sku: 'SKU-2', note: null },
      ],
    });
    expect(result).toEqual({ kind: 'unknown', reason: 'ambiguous' });
  });

  it('is not ambiguous when multiple rows in a layer agree on the same sku', () => {
    const result = resolveBarcode({
      ...none,
      skuRefExists: false,
      key: '0012345678905',
      globalMappingMatches: [
        { sku: 'SKU-1', note: 'a' },
        { sku: 'SKU-1', note: 'b' },
      ],
    });
    expect(result.kind).toBe('resolved');
  });

  it('falls back to an exact sku_refs match when no mapping layer matches', () => {
    const result = resolveBarcode({ ...none, skuRefExists: true, key: 'SKU-00123' });
    expect(result).toEqual({ kind: 'resolved', sku: 'SKU-00123', mappingNote: null, source: 'sku_ref' });
  });

  it('is unmapped when no layer matches', () => {
    const result = resolveBarcode({ ...none, skuRefExists: false, key: 'nope' });
    expect(result).toEqual({ kind: 'unknown', reason: 'unmapped' });
  });

  it('prefers a mapping over a coincidental sku_refs match', () => {
    const result = resolveBarcode({
      ...none,
      skuRefExists: true,
      key: 'SKU-00123',
      globalMappingMatches: [{ sku: 'SKU-OTHER', note: null }],
    });
    expect(result).toEqual({ kind: 'resolved', sku: 'SKU-OTHER', mappingNote: null, source: 'global_mapping' });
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
