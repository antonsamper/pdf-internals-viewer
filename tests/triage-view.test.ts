import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import type { TriageRow } from '../src/lib/pdf/triage';
import type { PdfDocumentInfo } from '../src/lib/pdf/types';

// @ts-expect-error Node ESM fixture generators have no declaration file.
import { classicPdf, compressedPdf, minimalPdf, predictedStreamsPdf, sameOffsetPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { PdfInspector } from '../src/lib/pdf/inspector';
import { asMinimums, countText, mayMissObjects, splitTriage } from '../src/lib/triage-view';

const row = (key: string, values: Partial<TriageRow>): TriageRow => {
  return { detail: '', key, label: key, ...values };
};

const open = (bytes: Uint8Array) => {
  return new PdfInspector().open(bytes, 'view.pdf');
};

const misses = (document: PdfDocumentInfo) => {
  return mayMissObjects(
    document,
    new Map(
      document.objects.map((object) => {
        return [object.id, object];
      })
    )
  );
};

describe('splitTriage', () => {
  it('hides only a check that ran in full and counted zero', () => {
    const { empty, shown } = splitTriage([
      row('found', { count: 2 }),
      row('nothing', { count: 0 }),
      row('no-bytes', { bytes: true, count: 0 }),
      row('cut-short', { count: 0, minimum: true }),
      row('locked', { value: 'Locked' }),
      row('unknown', {}),
    ]);

    expect(
      empty.map((item) => {
        return item.key;
      })
    ).toEqual(['nothing', 'no-bytes']);
    expect(shown.map(countText)).toEqual(['2', 'None found, check incomplete', 'Locked', '—']);
  });
});

describe('countText', () => {
  it('groups the digits of every count, and says when a zero is not the full answer', () => {
    expect(countText(row('scripts', { count: 5000 }))).toBe('5,000');
    expect(countText(row('scripts', { count: 5000, minimum: true }))).toBe('At least 5,000');
    expect(countText(row('scripts', { count: 0 }))).toBe('0');
    expect(countText(row('scripts', { count: 0, minimum: true }))).toBe('None found, check incomplete');
    expect(countText(row('after-eof', { bytes: true, count: 2048 }))).toBe('2.0 KiB');
  });
});

describe('asMinimums', () => {
  it('leaves out rows without a count and bytes read from the file itself', () => {
    const rows = asMinimums([
      row('scripts', { count: 0 }),
      row('after-eof', { bytes: true, count: 0 }),
      row('no-marker', { value: 'None' }),
    ]);

    expect(
      rows.map((item) => {
        return item.minimum;
      })
    ).toEqual([true, undefined, undefined]);
  });
});

describe('mayMissObjects', () => {
  it('trusts the counts of files read in full', async () => {
    expect(misses(await open(minimalPdf().bytes))).toBe(false);
    expect(misses(await open(compressedPdf().bytes))).toBe(false);
  });

  it('does not trust a file that may be cut off, even when its index was read', async () => {
    const document = await open(minimalPdf().bytes);

    expect(misses({ ...document, cutOff: { certain: false } })).toBe(true);
  });

  /** The packed objects are 1, 2, 3 and 5, and the entry for object 5 gives the place of object 3. */
  const wrongPackedIndex = () => {
    const bytes = Buffer.from(compressedPdf().bytes);
    const entry = bytes.indexOf(Buffer.from([2, 0, 0, 0, 6, 0, 3]));

    bytes[entry + 6] = 2;

    return new Uint8Array(bytes);
  };

  const replaced = (bytes: Uint8Array, text: string, replacement: string) => {
    return new Uint8Array(Buffer.from(Buffer.from(bytes).toString('latin1').replace(text, replacement), 'latin1'));
  };

  it.each([
    [
      'an entry that leads to another object',
      sameOffsetPdf({
        catalogue: '/OpenAction 5 0 R',
        objects: [
          [4, '<< /A 1 >>'],
          [6, '<< /S /JavaScript /JS (a;) >>'],
        ],
        sameOffset: [[5, 4]],
      }).bytes,
      'Cross-reference target has a different object identity',
    ],
    ['an entry with the wrong place in an object stream', wrongPackedIndex(), 'Object stream index does not match xref'],
    ['a damaged stream keyword', replaced(minimalPdf().bytes, '>>\nstream\n', '>>\nstrexm\n'), 'Damaged stream keyword: '],
  ])('does not trust a file with %s, although the object is in the index', async (_, bytes, warning) => {
    const document = await open(bytes);

    expect(document.recovered).toBe(false);
    expect(
      document.objects.flatMap((object) => {
        return object.warnings;
      })
    ).toContainEqual(expect.stringContaining(warning));
    expect(misses(document)).toBe(true);
  });

  it.each([
    ['bytes before its header', minimalPdf({ before: 'junk\n' }).bytes, 'PDF header found at offset 5'],
    [
      'a wrong stream /Length',
      classicPdf([
        [1, '<< /Type /Catalog /Pages 2 0 R >>'],
        [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
        [3, '<< /Type /Page /Parent 2 0 R /Contents 4 0 R /MediaBox [0 0 612 792] >>'],
        [4, '<< /Length 9 >>\nstream\n0 0 m 10 10 l S\nendstream'],
      ]).bytes,
      'does not point at endstream',
    ],
  ])('trusts a file with %s, which the parser puts right', async (_, bytes, warning) => {
    const document = await open(bytes);

    expect(document.warnings).toContainEqual(expect.stringContaining(warning));
    expect(misses(document)).toBe(false);
  });

  it.each([
    ['an object that is not in the index', 'Object 90 0 could not be resolved.', true],
    ['an object with an offset outside the file', 'Object 90 0 is unavailable: invalid cross-reference offset 999999.', true],
    ['a warning about an object that is in the index', "Object 2 0: the page tree root has no /Kids, so there's no page list.", false],
    ['a note that the file was unlocked', 'Encrypted document unlocked locally. Properties are decrypted.', false],
    ['a page tree that could not be read', 'Page tree: Too deep', true],
    ['a cut-off object that is in the index', 'Object 2 0 appears corrupted or truncated', false],
    ['a cut-off object that is not in the index', 'Object 90 0 appears corrupted or truncated', true],
    [
      'more cut-off objects than the warnings name',
      'Corrupted or truncated objects not listed: 3 more objects run into the next one.',
      true,
    ],
    ['a cut-off cross-reference stream', 'Cut-off row in the cross-reference stream at byte offset 20: short', true],
    ['an inspection limit', 'The trailer is past the inspection limit.', true],
    ['a warning the inspector does not know', 'Error parsing xref at 20', true],
  ])('reads the warnings for %s', async (_, warning, expected) => {
    expect(misses({ ...(await open(minimalPdf().bytes)), warnings: [warning] })).toBe(expected);
  });

  it('does not trust a file with an object, an object stream or a cross-reference stream that could not be read in full', async () => {
    const invalidOffset = new Uint8Array(readFileSync('public/samples/broken-xref.pdf'));

    expect(misses(await open(invalidOffset))).toBe(true);
    expect(misses(await open(predictedStreamsPdf({ objStm: { columns: 10 }, xref: { columns: 7 } }).bytes))).toBe(false);
    expect(misses(await open(predictedStreamsPdf({ objStm: { columns: 10, extra: 4 } }).bytes))).toBe(true);
    expect(misses(await open(predictedStreamsPdf({ xref: { columns: 7, extra: 3 } }).bytes))).toBe(true);
  });

  it('does not trust a file the parser recovered', async () => {
    const text = Buffer.from(minimalPdf().bytes)
      .toString('latin1')
      .replace(/startxref\s+\d+/, 'startxref\n7');
    const document = await open(new Uint8Array(Buffer.from(text, 'latin1')));

    expect(document.recovered).toBe(true);
    expect(misses(document)).toBe(true);
  });
});
