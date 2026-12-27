import { describe, expect, it } from 'vitest';
import {
  diffMappingCsv,
  diffSkuCsv,
  parseCsv,
  parseMappingCsv,
  parseSkuCsv,
  toCsv,
  withBom,
} from '../../src/domain/csv';

describe('parseCsv', () => {
  it('parses simple comma-separated rows', () => {
    expect(parseCsv('a,b,c\n1,2,3\n')).toEqual([
      ['a', 'b', 'c'],
      ['1', '2', '3'],
    ]);
  });

  it('strips a leading BOM', () => {
    expect(parseCsv('﻿a,b\n1,2')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
  });

  it('handles quoted fields with embedded commas and doubled quotes', () => {
    expect(parseCsv('barcode,sku,note\n4710,SKU-1,"Blue pen, 12-pack"\n4711,SKU-2,"He said ""hi"""')).toEqual([
      ['barcode', 'sku', 'note'],
      ['4710', 'SKU-1', 'Blue pen, 12-pack'],
      ['4711', 'SKU-2', 'He said "hi"'],
    ]);
  });

  it('handles CRLF and lone CR line endings', () => {
    expect(parseCsv('a,b\r\n1,2\r3,4')).toEqual([
      ['a', 'b'],
      ['1', '2'],
      ['3', '4'],
    ]);
  });

  it('ignores a trailing blank line', () => {
    expect(parseCsv('a,b\n1,2\n')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
  });
});

describe('parseMappingCsv / diffMappingCsv', () => {
  it('rejects a file missing the required header', () => {
    expect(parseMappingCsv('a,b\n1,2').error).toBe('missing_header');
  });

  it('classifies add / change / unchanged / rejected rows', () => {
    const { rows } = parseMappingCsv(
      [
        'barcode,sku,note',
        '4710088410610,SKU-00123,Blue pen 12-pack',
        '4710088410627,SKU-00999,Changed sku',
        '4710088410634,SKU-00555,Same as before',
        ',SKU-1,missing barcode',
        'abc,,missing sku',
        'LOC-A1,SKU-2,location barcode',
      ].join('\n'),
    );

    const diff = diffMappingCsv(
      rows,
      [
        { barcodeNorm: '4710088410627', sku: 'SKU-OLD', note: null },
        { barcodeNorm: '4710088410634', sku: 'SKU-00555', note: 'Same as before' },
      ],
      'LOC-',
    );

    expect(diff).toEqual([
      { status: 'add', rowNumber: 2, barcodeNorm: '4710088410610', sku: 'SKU-00123', note: 'Blue pen 12-pack' },
      {
        status: 'change',
        rowNumber: 3,
        barcodeNorm: '4710088410627',
        sku: 'SKU-00999',
        note: 'Changed sku',
        previousSku: 'SKU-OLD',
        previousNote: null,
      },
      {
        status: 'unchanged',
        rowNumber: 4,
        barcodeNorm: '4710088410634',
        sku: 'SKU-00555',
        note: 'Same as before',
      },
      { status: 'rejected', rowNumber: 5, barcode: '', reason: 'invalid_barcode' },
      { status: 'rejected', rowNumber: 6, barcode: 'abc', reason: 'missing_sku' },
      { status: 'rejected', rowNumber: 7, barcode: 'LOC-A1', reason: 'location_prefix' },
    ]);
  });
});

describe('parseSkuCsv / diffSkuCsv', () => {
  it('rejects a file missing the required header', () => {
    expect(parseSkuCsv('a,b\n1,2').error).toBe('missing_header');
  });

  it('classifies add / change / unchanged / rejected / remove rows', () => {
    const { rows } = parseSkuCsv(
      ['sku,name', 'SKU-1,Blue pen', 'SKU-2,New name', ',Missing sku', 'SKU-4,'].join('\n'),
    );

    const diff = diffSkuCsv(rows, [
      { sku: 'SKU-2', name: 'Old name' },
      { sku: 'SKU-9', name: 'Discontinued' },
    ]);

    expect(diff).toEqual([
      { status: 'add', rowNumber: 2, sku: 'SKU-1', name: 'Blue pen' },
      { status: 'change', rowNumber: 3, sku: 'SKU-2', name: 'New name', previousName: 'Old name' },
      { status: 'rejected', rowNumber: 4, sku: '', reason: 'missing_sku' },
      { status: 'rejected', rowNumber: 5, sku: 'SKU-4', reason: 'missing_name' },
      { status: 'remove', sku: 'SKU-9', name: 'Discontinued' },
    ]);
  });

  it('rejects repeated SKUs after the first occurrence', () => {
    const { rows } = parseSkuCsv(['sku,name', 'SKU-1,First', 'SKU-1,Second'].join('\n'));

    expect(diffSkuCsv(rows, [])).toEqual([
      { status: 'add', rowNumber: 2, sku: 'SKU-1', name: 'First' },
      { status: 'rejected', rowNumber: 3, sku: 'SKU-1', reason: 'duplicate_sku' },
    ]);
  });
});

describe('diffSkuCsv in merge mode', () => {
  it('adds and renames but never removes', () => {
    const { rows } = parseSkuCsv('sku,name\nSKU-1,New\nSKU-2,Renamed');
    expect(diffSkuCsv(rows, [{ sku: 'SKU-2', name: 'Old' }, { sku: 'SKU-9', name: 'Kept' }], 'merge').map((r) => [r.status, r.sku])).toEqual([
      ['add', 'SKU-1'],
      ['change', 'SKU-2'],
    ]);
  });
});

describe('toCsv / withBom', () => {
  it('quotes fields containing commas, quotes, or newlines', () => {
    expect(toCsv([['a', 'b,c', 'say "hi"', 'line1\nline2']])).toBe('a,"b,c","say ""hi""","line1\nline2"\r\n');
  });

  it('leaves plain fields unquoted', () => {
    expect(toCsv([['a', 'b', 'c']])).toBe('a,b,c\r\n');
  });

  it('prepends a BOM', () => {
    const withBomResult = withBom('a,b\r\n');
    expect(withBomResult.charCodeAt(0)).toBe(0xfeff);
    expect(withBomResult.slice(1)).toBe('a,b\r\n');
  });
});

describe('diffMappingCsv in an EAN-resolution job', () => {
  const rows = (...barcodes: string[]) => barcodes.map((barcode, i) => ({ rowNumber: i + 2, barcode, sku: 'S', note: null }));

  it('rejects the other spelling of an existing or earlier barcode, keeps exact matches', () => {
    const diff = diffMappingCsv(
      rows('0036000291452', '036000291452', '012345678905', '0012345678905'),
      [{ barcodeNorm: '036000291452', sku: 'S', note: null }],
      '',
      'ean',
    );
    expect(diff.map((d) => d.status)).toEqual(['rejected', 'unchanged', 'add', 'rejected']);
  });

  it('allows both spellings in norm mode', () => {
    const diff = diffMappingCsv(rows('036000291452', '0036000291452'), [], '', 'norm');
    expect(diff.map((d) => d.status)).toEqual(['add', 'add']);
  });

  it.each(['norm', 'ean'] as const)('rejects a repeat of the same spelling in %s mode', (mode) => {
    const diff = diffMappingCsv(rows('036000291452', '036000291452'), [], '', mode);
    expect(diff.map((d) => d.status)).toEqual(['add', 'rejected']);
    expect(diff[1]).toMatchObject({ reason: 'duplicate_barcode', barcode: '036000291452' });
  });
});
