import { describe, expect, it } from 'vitest';

import { byteLabel, fileSize } from '../src/lib/file-size';

describe('byteLabel', () => {
  it('uses the singular for one byte only', () => {
    expect([0, 1, 2, 21].map(byteLabel)).toEqual(['0 bytes', '1 byte', '2 bytes', '21 bytes']);
  });

  it('separates thousands with a comma', () => {
    expect(byteLabel(1_234_567)).toBe('1,234,567 bytes');
  });
});

describe('fileSize', () => {
  it.each([
    [0, '0 B'],
    [1023, '1,023 B'],
    [1024, '1.0 KiB'],
    [172_439, '168.4 KiB'],
    [1024 * 1010.5, '1,010.5 KiB'],
    [1024 * 1024, '1.0 MiB'],
    [64 * 1024 * 1024, '64.0 MiB'],
  ])('shows %i bytes as %s', (bytes, text) => {
    expect(fileSize(bytes)).toBe(text);
  });
});
