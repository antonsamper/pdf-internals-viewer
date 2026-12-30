import { describe, expect, it } from 'vitest';

// @ts-expect-error local JavaScript fixtures have no declarations
import { incrementalPdf, minimalPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { startXrefPlace, startXrefRange } from '../src/lib/pdf/start-xref';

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

const bytesOf = (text: string) => {
  return new Uint8Array(Buffer.from(text, 'latin1'));
};

/** The text at a place, up to the end of its first line. */
const lineAt = (bytes: Uint8Array, start: number) => {
  return Buffer.from(bytes.subarray(start)).toString('latin1').split('\n', 1)[0];
};

describe('startXrefPlace', () => {
  it.each([
    ['from the header, as PDFium counts', 'header', true],
    ['from the start of the file', 'file', undefined],
  ] as const)('finds the section when a file with bytes before its header counts %s', async (_case, from, xrefFromHeader) => {
    const { bytes, xref } = minimalPdf({ before: `${'x'.repeat(19)}\n`, countFrom: from });
    const document = await new PdfInspector().open(bytes);

    expect(document).toMatchObject({ recovered: false });
    expect(document.xrefFromHeader).toBe(xrefFromHeader);
    expect(document.startXref).toBe(from === 'header' ? xref - 20 : xref);
    expect(startXrefPlace(bytes, document.startXref ?? 0, document.recovered, document.xrefFromHeader)).toEqual({
      from,
      headerOffset: 20,
      range: { end: xref + 32, start: xref },
      section: true,
    });
    expect(lineAt(bytes, xref)).toBe('xref');
  });

  it.each([true, false])('uses the offset as written when the file starts with its header, and recovered is %s', (recovered) => {
    const { bytes, xref } = minimalPdf();

    expect(startXrefPlace(bytes, xref, recovered)).toEqual({
      from: 'file',
      headerOffset: 0,
      range: { end: xref + 32, start: xref },
    });
  });

  it.each([
    ['a gap', 9, ' \0\x80% note\n\xff', 'xref\n0 1', 'xref'],
    ['a gap of 5,000 bytes', 9, `% ${'note '.repeat(600)}\n`.padEnd(5000), 'xref\n0 1', 'xref'],
    ['a gap and no section', 9, '  ', '4 0 obj', '  '],
    ['a gap, inside the header', 8, '% note\n', 'xref\n0 1', '\n'],
  ])('selects the section after %s when the file starts with its header', (_case, offset, gap, section, first) => {
    const bytes = bytesOf(`%PDF-1.7\n${gap}${section}`);
    const { range } = startXrefPlace(bytes, offset, false);

    expect(Buffer.from(bytes.subarray(range?.start)).toString('latin1').startsWith(first)).toBe(true);
    expect(range?.start).toBe(first === 'xref' ? 9 + gap.length : offset);
  });

  it('selects the section after a gap in a file without a header', () => {
    expect(startXrefPlace(bytesOf('%XXX-1.7\n  xref\n0 1'), 9, false)).toMatchObject({ from: 'file', range: { start: 11 }, section: true });
  });

  it('selects the section and not the whitespace and comments the offset leads to', () => {
    const bytes = bytesOf(`x%PDF-1.7\n\n % ${'note '.repeat(20)}\nxref\n0 1`);
    const start = Buffer.from(bytes).indexOf('xref');

    expect(startXrefPlace(bytes, 10, true)).toMatchObject({ from: 'header', range: { start }, section: true });
  });

  it.each([
    ['the parser counted from the header', false, true, 'header'],
    ['the parser counted from the start of the file', false, false, 'file'],
    ['the file was rebuilt', true, false, 'header'],
  ] as const)('gives both sections when each count leads to one and %s', async (_case, recovered, fromHeader, from) => {
    const newest = Buffer.from(incrementalPdf().bytes);
    const older = newest.indexOf('\nxref\n') + 1;
    const newer = newest.lastIndexOf('\nxref\n') + 1;
    const gap = newer - older;
    // The offsets count from the header, and the bytes before it are as long as the gap between the two tables.
    const bytes = new Uint8Array(Buffer.concat([Buffer.from('x'.repeat(gap)), newest]));
    const document = await new PdfInspector().open(bytes);
    const [inFile, inHeader] = [gap + older, gap + newer];

    const [used, other] = from === 'header' ? [inHeader, inFile] : [inFile, inHeader];

    expect(document).toMatchObject({ recovered: false, startXref: inFile, xrefFromHeader: true });
    expect(startXrefPlace(bytes, inFile, recovered, fromHeader)).toEqual({
      from,
      headerOffset: gap,
      otherSection: other,
      range: { end: used + 32, start: used },
      section: true,
    });
  });

  it('finds a section counted from the start of a file that was rebuilt for another reason', () => {
    const { bytes, xref } = minimalPdf({ before: 'junk\n', countFrom: 'file' });

    expect(startXrefPlace(bytes, xref, true)).toMatchObject({ from: 'file', range: { start: xref }, section: true });
  });

  it.each([
    ['a table', 'xref\n0 1'],
    ['a table after whitespace and a comment', '\r\n % note\nxref\n0 1'],
    ['a stream', '7 0 obj\n<< /Type /XRef /Size 8 >>'],
    ['a stream without its type', '7 0 obj\n<< /Size 8 /W [1 2 1] >>'],
    ['a stream whose type comes after a long /Index', `7 0 obj\n<< /Index [${'100000 1 '.repeat(100_000)}] /Type /XRef >>`],
    ['a stream with another dictionary and its type first', '7 0 obj\n<< /Encrypt << /CF << /Type /CryptFilter >> >> /Type /XRef >>'],
    ['a stream with escapes in its names', '7 0 obj\n<< /Ty#70e /XR#65f >>'],
    ['a stream with keywords in a string', '7 0 obj\n<< /Note (up(stream) \\) endobj % >>) /Type /XRef >>'],
  ])('prefers %s where PDFium looks over an object where the parser does', (_case, section) => {
    // The file offset leads to "4 0 obj" and the same offset from the header to the section.
    const gap = 30;
    const bytes = bytesOf(`${`${'x'.repeat(gap)}%PDF-1.7\n`.padEnd(80)}${'4 0 obj 1 endobj'.padEnd(gap)}${section}`);

    const place = startXrefPlace(bytes, 80, true);

    expect(place).toMatchObject({ from: 'header', section: true });
    expect(place.range?.start).toBe(80 + gap + section.search(/xref|7 0 obj/));
  });

  it.each([
    ['another object', '4 0 obj\n<< /Type /Page >>\nendobj\n5 0 obj\n<< /Type /XRef >>'],
    ['a font with a /W array', '8 0 obj\n<< /Type /Font /Subtype /CIDFontType2 /W [0 [500]] >>\nendobj'],
    ['stream data that looks like a dictionary', '8 0 obj\n<< /Length 20 >>\nstream\n/Type /XRef /W [1 2 1]\nendstream'],
    ['a dictionary with the type of a stream inside it', '8 0 obj\n<< /A << /Type /XRef /W [1 2 1] >> /B [/Type /XRef] >>\nendobj'],
    ['a word that starts with xref', 'xrefs'],
    ['other text', 'Helvetica >>'],
  ])('uses the place PDFium looks, and says it holds no section, for %s', (_case, text) => {
    const bytes = bytesOf(`junk%PDF-1.7\n${text}`);

    expect(startXrefPlace(bytes, 9, true)).toMatchObject({ from: 'header', range: { start: 13 }, section: false });
  });

  it.each([
    ['the number of a stream', '17 0 obj\n<< /Type /XRef >>', 'file', true],
    ['the word startxref', 'startxref\n17', 'header', false],
  ])('does not take a place inside %s for a section', (_case, text, from, section) => {
    // One byte before the header, so PDFium looks one byte after the parser. The second case starts at the "t".
    const bytes = bytesOf(`x%PDF-1.7\n${text}`);
    const offset = text.startsWith('start') ? 14 : 10;

    expect(startXrefPlace(bytes, offset, true)).toMatchObject({ from, section });
  });

  it.each([
    ['the header', 8, false],
    ['the header', 9, true],
    ['the start of the file', 8, false],
  ])('finds a section after a gap by %s only when the offset is not inside a header: %i', (from, offset, section) => {
    const text = from === 'the header' ? `${'x'.repeat(20)}%PDF-1.7\n% note\nxref\n0 1` : `x%PDF-1${' '.repeat(20)}xref\n0 1`;

    expect(startXrefPlace(bytesOf(text), offset, true).section).toBe(section);
  });

  it('counts from the first %PDF, with or without its dash, as PDFium does', () => {
    const bytes = bytesOf('ab%PDFzz\n%PDF-1.7\nxref\n0 1');

    expect(startXrefPlace(bytes, 16, true)).toMatchObject({ from: 'header', headerOffset: 2, range: { start: 18 }, section: true });
  });

  it.each([
    ['at the last offset PDFium checks', 1024, { from: 'header', headerOffset: 1024, section: true }],
    ['past it', 1025, { from: 'file', headerOffset: undefined, section: false }],
  ])('looks for the header %s', (_case, length, place) => {
    const { bytes } = minimalPdf({ before: 'x'.repeat(length) });

    expect(startXrefPlace(bytes, minimalPdf().xref, true)).toMatchObject(place);
  });

  it.each([
    ['past the end once counted from the header', 20],
    ['too large to hold exactly', 1e20],
    ['too large for a number', Number.POSITIVE_INFINITY],
  ])('selects nothing for an offset %s', (_case, offset) => {
    const place = startXrefPlace(bytesOf('junk%PDF-1.7\n1 0 obj\n'), offset, true);

    expect(place).toEqual({ from: 'header', headerOffset: 4, range: undefined, section: false });
  });
});
