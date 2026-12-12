import { describe, expect, it } from 'vitest';
import { parseCsv } from '@/lib/csv';

describe('parseCsv', () => {
  it('parses UTF-8 BOM, quoted cells, and escaped double quotes', () => {
    const raw = '\uFEFF"SKU","Tên sản phẩm","Ghi chú"\r\n"LOGI-M331","Chuột ""Silent"" M331","Ổn định"\r\n';
    const rows = parseCsv(raw);
    expect(rows).toEqual([
      ['SKU', 'Tên sản phẩm', 'Ghi chú'],
      ['LOGI-M331', 'Chuột "Silent" M331', 'Ổn định'],
    ]);
  });

  it('throws on malformed trailing quotes or unclosed quotes', () => {
    expect(() => parseCsv('"abc"def')).toThrow();
    expect(() => parseCsv('"unclosed')).toThrow();
  });
});
