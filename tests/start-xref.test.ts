import { describe, expect, it } from 'vitest';

// @ts-expect-error local JavaScript fixtures have no declarations
import { minimalPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { startXrefRange } from '../src/lib/pdf/start-xref';

describe('startXrefRange', () => {
  it.each([
    ['at the start of the file', 0, { end: 32, start: 0 }],
    ['inside the file', 40, { end: 72, start: 40 }],
    ['32 bytes before the end', 68, { end: 100, start: 68 }],
    ['less than 32 bytes before the end', 69, { end: 100, start: 69 }],
    ['at the last byte', 99, { end: 100, start: 99 }],
  ])('selects the bytes at an offset %s', (_case, offset, range) => {
    expect(startXrefRange(offset, 100)).toEqual(range);
  });

  it.each([
    ['equal to the length of the file', 100],
    ['one past the length of the file', 101],
    ['too large to hold exactly', 1e20],
    ['too large for a number', Number.POSITIVE_INFINITY],
  ])('selects nothing for an offset %s', (_case, offset) => {
    expect(startXrefRange(offset, 100)).toBeUndefined();
  });
});

describe('the startxref offset read from a file', () => {
  it.each([
    ['0', 0],
    ['999999', 999_999],
    ['9'.repeat(400), Number.POSITIVE_INFINITY],
    ['-5', undefined],
    ['none', undefined],
  ])('reads %s', async (startXref, offset) => {
    const document = await new PdfInspector().open(minimalPdf({ startXref }).bytes);

    expect(document.startXref).toBe(offset);
  });
});
