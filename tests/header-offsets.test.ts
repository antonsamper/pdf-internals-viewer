import { readFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';

import type { ByteRange, PdfDocumentInfo, PdfObjectRecord } from '../src/lib/pdf/types';

// @ts-expect-error local JavaScript fixtures have no declarations
import { hybridLayoutPdf, xrefSectionsPdf } from '../scripts/fixtures/action-fixtures.mjs';
// @ts-expect-error local JavaScript fixtures have no declarations
import { classicPdf, compressedPdf, incrementalPdf, minimalPdf, xrefStreamPdf } from '../scripts/fixtures/pdf-fixtures.mjs';
import { PdfInspector } from '../src/lib/pdf/inspector';

const CATALOGUE = '<< /Type /Catalog /Pages 2 0 R >>';
const PAGES = '<< /Type /Pages /Kids [3 0 R] /Count 1 >>';
const page = (size: number) => {
  return `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${size} ${size}] /Contents 4 0 R >>`;
};

const CONTENTS = '<< /Length 5 0 R >>\nstream\n0 0 m % endstream endobj\nendstream';
const OBJECTS: [number, string][] = [
  [1, CATALOGUE],
  [2, PAGES],
  [3, page(200)],
  [4, CONTENTS],
  [5, '24'],
];
const JUNK = `${'x'.repeat(19)}\n`;
const XREF_KEYS = '/Size 60 /W [1 4 2]';
/** A section for `xrefSectionsPdf` that lists the catalogue, the page tree and a page 200 wide. Object 9 is packed and not listed. */
const FIRST = {
  objects: [
    ['catalogue', 1, CATALOGUE],
    ['pages', 2, PAGES],
    ['page', 3, page(200)],
    ['packed', 6, [[9, '(packed)']]],
  ],
  table: { 1: 'catalogue', 2: 'pages', 3: 'page', 6: 'packed' },
};
const { objects: FIRST_OBJECTS, table: FIRST_ROWS } = FIRST;
const COUNT_NOTE = /^Cross-reference offsets: .+PDFium may read different copies of objects\.$/;

const bytesOf = (text: string) => {
  return Buffer.from(text, 'latin1');
};

/** A later copy of the page that no cross-reference gives. Only a rebuild reads it. */
const withLaterPage = (bytes: Uint8Array) => {
  return Buffer.concat([bytes, bytesOf(`3 0 obj\n${page(300)}\nendobj\n%%EOF\n`)]);
};

/** A prefixed file with a later copy of the page before its startxref, which `end` replaces with all that follows it. */
const withoutEnd = (text: string, end: string) => {
  return bytesOf(`${JUNK}${text.slice(0, text.lastIndexOf('startxref'))}3 0 obj\n${page(300)}\nendobj\n${end}`);
};

const FILES: [string, () => Uint8Array][] = [
  [
    'an xref table and a referenced /Length',
    () => {
      return classicPdf(OBJECTS).bytes;
    },
  ],
  [
    'two xref tables',
    () => {
      return incrementalPdf().bytes;
    },
  ],
  [
    'a cross-reference stream',
    () => {
      return xrefStreamPdf(OBJECTS, new Map()).bytes;
    },
  ],
  [
    'an object stream',
    () => {
      return compressedPdf().bytes;
    },
  ],
  [
    'a hybrid section',
    () => {
      return xrefSectionsPdf({ sections: [{ ...FIRST, stream: { id: 8, keys: XREF_KEYS, rows: { 9: 'packed.9' } } }] }).bytes;
    },
  ],
  [
    'encrypted objects and two hybrid sections',
    () => {
      return hybridLayoutPdf({
        encrypt: true,
        objects: [
          ['catalogue', 1, CATALOGUE],
          ['pages', 2, PAGES],
          ['page', 3, page(200)],
          ['contents', 4, '<< /Length 5 >>\nstream\n0 0 m\nendstream'],
        ],
        stream: {},
        table: { 1: 'catalogue', 2: 'pages', 3: 'page', 4: 'contents' },
        update: { objects: [['info', 5, '<< /Title (Title) >>']], stream: { 5: 'info' }, table: {} },
      }).bytes;
    },
  ],
];

const moved = (range: ByteRange | undefined, by: number) => {
  return range && { end: range.end + by, start: range.start + by };
};

const movedRecord = (record: PdfObjectRecord, by: number) => {
  const { provenance, stream } = record;

  return {
    ...record,
    ...(provenance.type === 'file' ? { provenance: { ...provenance, range: moved(provenance.range, by) } } : {}),
    // A decoded range counts from the start of the decoded bytes, so only its container moves.
    ...(provenance.type === 'decoded' ? { provenance: { ...provenance, containerRange: moved(provenance.containerRange, by) } } : {}),
    ...(stream?.range ? { stream: { ...stream, range: moved(stream.range, by) } } : {}),
  };
};

const open = (bytes: Uint8Array) => {
  return new PdfInspector().open(new Uint8Array(bytes));
};

const countNotes = ({ warnings }: PdfDocumentInfo) => {
  return warnings.filter((warning) => {
    return COUNT_NOTE.test(warning);
  });
};

const pageBox = ({ objects }: PdfDocumentInfo) => {
  return /\/MediaBox \[([^\]]+)\]/.exec(
    objects.find(({ id }) => {
      return id === '3 0';
    })?.source ?? ''
  )?.[1];
};

describe('offsets in a file with bytes before its header', () => {
  it.each(FILES)('counts them from the header for %s, and gives places in the file', async (_case, build) => {
    const plain = withLaterPage(build());
    const bytes = Buffer.concat([bytesOf(JUNK), plain]);
    const inspector = new PdfInspector();
    const [expected, document] = [await open(plain), await inspector.open(new Uint8Array(bytes))];

    expect(expected.recovered).toBe(false);
    expect(document).toMatchObject({ pages: expected.pages, recovered: false, xrefFormat: expected.xrefFormat, xrefFromHeader: true });
    expect(document.objects).toEqual(
      expected.objects.map((record) => {
        return movedRecord(record, JUNK.length);
      })
    );

    for (const { objectNumber, provenance, stream, id } of document.objects) {
      if (provenance.type === 'file') {
        expect(bytes.subarray(provenance.range.start).toString('latin1')).toMatch(new RegExp(`^${objectNumber} 0 obj`));
      }

      if (stream?.range) {
        const { bytes: raw, error } = inspector.readStream(id, 'raw');

        expect(error).toBeUndefined();
        expect(Buffer.from(raw).equals(bytes.subarray(stream.range.start, stream.range.end))).toBe(true);
      }
    }
  });

  it.each(FILES)('counts them from the start of the file for %s', async (_case, build) => {
    const plain = withLaterPage(build());
    // The header moves two bytes on, over the comment after it, so every offset still leads to the same place in the file.
    const bytes = Buffer.from(plain);

    bytes.write('\n\n%PDF-1.7\n%', 0, 'latin1');

    const [expected, document] = [await open(plain), await open(bytes)];

    expect(document).toMatchObject({ objects: expected.objects, pages: expected.pages, recovered: false });
    expect(document.xrefFromHeader).toBeUndefined();
    expect(document.warnings).toEqual(['PDF header found at offset 2 (expected 0)', ...expected.warnings]);
  });

  it('reads the newer table when startxref leads to the older one from the start of the file', async () => {
    const plain = Buffer.from(incrementalPdf().bytes);
    const gap = plain.lastIndexOf('\nxref\n') - plain.indexOf('\nxref\n');
    const document = await open(Buffer.concat([bytesOf('x'.repeat(gap)), plain]));
    const expected = await open(plain);

    expect(document).toMatchObject({ pages: ['3 0'], recovered: false, xrefFromHeader: true });
    expect(document.objects).toHaveLength(expected.objects.length);
    expect(
      document.objects.find(({ id }) => {
        return id === '3 0';
      })?.source
    ).toContain('/Rotate 90');
  });

  it.each([
    ['at the last offset PDFium checks', 1024, '', true],
    ['no further than that', 1025, '', undefined],
    ['at the first of two', 4, '%PDF-1.4\n', true],
    ['without the dash after it', 4, '%PDFzz\n', true],
  ])('looks for the header %s', async (_case, length, first, xrefFromHeader) => {
    // The offsets count from the start of `first`, or from the real header when there is none.
    const { bytes } = classicPdf(OBJECTS, { before: first, countFrom: 'file' });
    const document = await open(withLaterPage(Buffer.concat([bytesOf('x'.repeat(length)), bytes])));

    expect(document.xrefFromHeader).toBe(xrefFromHeader);
    expect(document.recovered).toBe(!xrefFromHeader);
    expect(pageBox(document)).toBe(xrefFromHeader ? '0 0 200 200' : '0 0 300 300');
  });

  it.each([1019, 1020, 1021, 1022, 1023, 1024])('takes the version from a header at offset %i', async (length) => {
    const { bytes } = classicPdf(OBJECTS, { before: 'x'.repeat(length) });
    // Without a startxref, the parser reads the header again while it rebuilds the cross-references.
    const files = [bytes, bytesOf(Buffer.from(bytes).toString('latin1').replace('startxref', 'startxxxx'))].map((file) => {
      return bytesOf(Buffer.from(file).toString('latin1').replace('%PDF-1.7', '%PDF-1.3'));
    });

    for (const file of files) {
      const document = await open(file);

      expect(document.version).toBe('1.3');
      expect(document.warnings).toContain(`PDF header found at offset ${length} (expected 0)`);
      expect(document.warnings).not.toContain('PDF header not found, using default version');
    }
  });

  it.each([1025, 1026])('finds no header at offset %i, as PDFium does not', async (length) => {
    const { bytes } = classicPdf(OBJECTS, { before: 'x'.repeat(length) });
    const document = await open(bytes);

    expect(document.warnings).toContain('PDF header not found, using default version');
  });

  it.each([
    ['whitespace', '\n '],
    ['a comment', '% note\n'],
  ])('reads a section after %s, as PDFium does', async (_case, gap) => {
    const { bytes, xref } = classicPdf(OBJECTS);
    const text = Buffer.from(bytes).toString('latin1');
    const document = await open(withLaterPage(bytesOf(`${JUNK}${text.slice(0, xref)}${gap}${text.slice(xref)}`)));

    expect(document).toMatchObject({ recovered: false, xrefFromHeader: true });
    expect(pageBox(document)).toBe('0 0 200 200');
  });

  it.each([
    ['leads nowhere', 5],
    ['leads back to the same section', undefined],
  ])('rebuilds the cross-references when a /Prev %s', async (_case, prev) => {
    const plain = Buffer.from(incrementalPdf().bytes);
    const newest = plain.lastIndexOf('\nxref\n') + 1;
    const text = plain.toString('latin1').replace(/\/Prev \d+/, `/Prev ${prev ?? newest}`);
    const document = await open(withLaterPage(bytesOf(JUNK + text)));

    expect(document).toMatchObject({ pages: ['3 0'], recovered: true });
    expect(document.xrefFromHeader).toBeUndefined();
    expect(pageBox(document)).toBe('0 0 300 300');
    expect(countNotes(document)).toHaveLength(1);
  });

  it("rebuilds the cross-references, as PDFium does, when the oldest table's first entry leads to another object", async () => {
    // The catalogue is object 4, so the wrong entry for object 1 is the only fault.
    const { bytes } = classicPdf([
      [1, '(first)'],
      [2, PAGES],
      [3, page(200)],
      [4, CATALOGUE],
    ]);
    const text = Buffer.from(bytes)
      .toString('latin1')
      .replace(/(?<=65535 f \n)\d{10}/, '0000000030')
      .replace('/Root 1 0 R', '/Root 4 0 R');
    const document = await open(withLaterPage(bytesOf(JUNK + text)));

    expect(document).toMatchObject({ pages: ['3 0'], recovered: true });
    expect(pageBox(document)).toBe('0 0 300 300');
  });

  it('keeps the count from the header with a long gap before the catalogue', async () => {
    const [replacement, original] = [`${' '.repeat(1100)}1 0 obj`, '1 0 obj'];
    const plain = Buffer.from(classicPdf(OBJECTS).bytes).toString('latin1');
    const grown = replacement.length - original.length;
    const at = plain.indexOf(original);
    const text = plain.replace(original, replacement).replaceAll(/^\d{10}(?= 00000 n)|(?<=startxref\n)\d+/gm, (offset) => {
      return String(Number(offset) > at ? Number(offset) + grown : Number(offset)).padStart(offset.length, '0');
    });
    const [expected, document] = [await open(withLaterPage(bytesOf(text))), await open(withLaterPage(bytesOf(JUNK + text)))];

    expect(expected.recovered).toBe(false);
    expect(document).toMatchObject({ pages: expected.pages, recovered: false, xrefFromHeader: true });
    expect(pageBox(document)).toBe('0 0 200 200');
  });

  it('rebuilds the cross-references when the table has rows of 19 bytes, which PDFium reads in its own way', async () => {
    const text = Buffer.from(classicPdf(OBJECTS).bytes)
      .toString('latin1')
      .replaceAll(/ ([fn]) \n/g, ' $1\n');
    const document = await open(withLaterPage(bytesOf(JUNK + text)));

    expect(document).toMatchObject({ pages: ['3 0'], recovered: true });
    expect(countNotes(document)).toHaveLength(1);
  });

  it.each([
    ['keeps the count from the header when a cross-reference stream decodes to 1 MiB', 1, true],
    ['rebuilds the cross-references when one decodes to more than the 16 MiB that count may use', 17, undefined],
  ])('%s', async (_case, size, xrefFromHeader) => {
    const { bytes, offsets } = xrefSectionsPdf({ sections: [FIRST] });
    const rows = Buffer.alloc(size * 1024 * 1024);

    ['catalogue', 'pages', 'page'].forEach((key, index) => {
      rows.writeUInt8(1, index * 7);
      rows.writeUInt32BE(offsets[key], index * 7 + 1);
    });

    const data = deflateSync(rows);
    const keys = `/Type /XRef /Size 60 /Root 1 0 R /W [1 4 2] /Index [1 3] /Filter /FlateDecode /Length ${data.length}`;
    const document = await open(
      Buffer.concat([
        bytesOf(JUNK),
        bytes,
        bytesOf(`8 0 obj\n<< ${keys} >>\nstream\n`),
        data,
        bytesOf(`\nendstream\nendobj\nstartxref\n${bytes.length}\n%%EOF\n`),
      ])
    );

    expect(document.pages).toEqual(['3 0']);
    expect(document.xrefFromHeader).toBe(xrefFromHeader);
    expect(countNotes(document)).toHaveLength(xrefFromHeader ? 0 : 1);
  });

  it.each([
    ['letters after the startxref offset', /\n%%EOF/, 'abc\n%%EOF'],
    ['startxref inside a longer word', 'startxref', 'zstartxref'],
    ['a table with an object number above the highest PDFium reads', 'trailer', '30000000 1\n0000000000 65535 f \ntrailer'],
    ['a /Prev that is negative as a 32-bit number once the bytes before the header are added', '/Root', '/Prev 2147483640 /Root'],
  ])('rebuilds the cross-references, and says PDFium may differ, with %s', async (_case, original, replacement) => {
    const text = Buffer.from(classicPdf(OBJECTS).bytes).toString('latin1').replace(original, replacement);
    const document = await open(bytesOf(JUNK + text));

    expect(document).toMatchObject({ pages: ['3 0'], recovered: true });
    expect(countNotes(document)).toHaveLength(1);
  });

  // PDFium finds a startxref that begins 17 to 4,104 bytes from the end of the file.
  it.each([
    [16, '\n', true, 1],
    [17, '\n', false, 0],
    [4104, '\n', false, 0],
    [4105, '\n', true, 1],
    [4104, '<', true, 1],
    [4105, '<', true, 0],
  ])(
    'reads a startxref %i bytes from the end, padded with %j, as PDFium does or says when it may differ',
    async (length, padding, recovered, notes) => {
      const text = Buffer.from(classicPdf(OBJECTS).bytes).toString('latin1');
      const end = text.slice(text.lastIndexOf('startxref')).replace('%%EOF\n', '');
      const document = await open(withoutEnd(text, `${end}${padding.repeat(length - end.length)}`));

      expect(document).toMatchObject({ pages: ['3 0'], recovered });
      expect(pageBox(document)).toBe(recovered ? '0 0 300 300' : '0 0 200 200');
      expect(countNotes(document)).toHaveLength(notes);
    }
  );

  it('says PDFium may differ when the last startxref is too near the end, so PDFium reads the one before it', async () => {
    const text = Buffer.from(classicPdf(OBJECTS).bytes).toString('latin1');
    const last = text.slice(text.lastIndexOf('startxref')).replace('\n%%EOF\n', '');
    const document = await open(withoutEnd(text, `startxref\n5\n%%EOF\n${last}`));

    expect(document.recovered).toBe(true);
    expect(countNotes(document)).toHaveLength(1);
  });

  // PDFium reads the first 256 digits of a number.
  it.each([
    [11, 1],
    [256, 1],
    [257, 0],
  ])('reads a startxref offset padded with zeros to %i digits as PDFium does', async (digits, notes) => {
    const text = Buffer.from(minimalPdf().bytes).toString('latin1');
    const offset = /startxref\s+(\d+)/.exec(text)?.[1] ?? '';
    const document = await open(withoutEnd(text, `startxref\n${offset.padStart(digits, '0')}\n%%EOF\n${'<'.repeat(2000)}`));

    expect(document.recovered).toBe(true);
    expect(countNotes(document)).toHaveLength(notes);
  });

  it('says nothing when the offset only leads into the word startxref', async () => {
    const { bytes, xref } = classicPdf(OBJECTS, { before: 'x'.repeat(1000), countFrom: 'file' });
    const text = Buffer.from(bytes).toString('latin1');
    const header = text.lastIndexOf('startxref') + 'start'.length - xref;
    const moved = Buffer.from(classicPdf(OBJECTS, { before: 'x'.repeat(header), countFrom: 'file' }).bytes);
    const document = await open(moved);

    expect(document.recovered).toBe(false);
    expect(countNotes(document)).toEqual([]);
  });

  it('keeps the count from the header while an encrypted file is locked, and once it opens', async () => {
    const bytes = new Uint8Array(Buffer.concat([bytesOf(JUNK), readFileSync('tests/fixtures/encryption/AES-128-password.pdf')]));

    expect(await new PdfInspector().open(bytes)).toMatchObject({ locked: true, xrefFromHeader: true });
    expect(await new PdfInspector().open(bytes, 'locked.pdf', 'secret')).toMatchObject({
      locked: false,
      recovered: false,
      xrefFromHeader: true,
    });
  });

  it('rebuilds an encrypted file whose table frees its /Encrypt dictionary, so it opens', async () => {
    const text = readFileSync('tests/fixtures/encryption/RC4-128-empty.pdf').toString('latin1');
    const encrypt = Number(/\/Encrypt (\d+) 0 R/.exec(text)?.[1]);
    const table = text.lastIndexOf('xref\n0 ');
    const row = text.indexOf('\n', table + 'xref\n'.length) + 1 + encrypt * 20;
    const document = await open(bytesOf(`${JUNK}${text.slice(0, row)}0000000000 00000 f \n${text.slice(row + 20)}`));

    expect(document).toMatchObject({ locked: false, pages: ['3 0'], recovered: true });
    expect(countNotes(document)).toHaveLength(1);
  });

  it('reads an object stream over 16 MiB after it keeps the count from the header', async () => {
    const packed = `9 0 ${'(packed)'.padEnd(17 * 1024 * 1024)}`;
    const data = deflateSync(packed);
    const { bytes, offsets } = xrefSectionsPdf({ sections: [FIRST] });
    const head = `6 0 obj\n<< /Type /ObjStm /N 1 /First 4 /Filter /FlateDecode /Length ${data.length} >>\nstream\n`;
    const start = bytes.length + head.length + data.length + '\nendstream\nendobj\n'.length;
    const rows = [1, 2, 3].map((id) => {
      return [1, offsets[['catalogue', 'pages', 'page'][id - 1]], 0];
    });
    const entries = Buffer.concat(
      [...rows, [1, bytes.length, 0], [2, 6, 0]].map(([type, field, last]) => {
        const row = Buffer.alloc(7);

        row.writeUInt8(type, 0);
        row.writeUInt32BE(field, 1);
        row.writeUInt16BE(last, 5);

        return row;
      })
    );
    const document = await open(
      Buffer.concat([
        bytesOf(JUNK),
        bytes,
        bytesOf(head),
        data,
        bytesOf('\nendstream\nendobj\n'),
        bytesOf(`8 0 obj\n<< /Type /XRef /Size 60 /Root 1 0 R /W [1 4 2] /Index [1 3 6 1 9 1] /Length ${entries.length} >>\nstream\n`),
        entries,
        bytesOf(`\nendstream\nendobj\nstartxref\n${start}\n%%EOF\n`),
      ])
    );

    expect(document.xrefFromHeader).toBe(true);
    expect(
      document.objects.find(({ id }) => {
        return id === '9 0';
      })?.source
    ).toContain('(packed)');
  });

  describe('when the header count leads to sections', () => {
    const LATER = { objects: [['later', 3, page(210)]], table: { 3: 'later' } };
    const other = { objects: [['other', 7, '(other)']], stream: { id: 10, keys: XREF_KEYS, rows: { 7: 'other' } } };
    const unsized = (rows: Record<number, string>) => {
      return { id: 10, keys: '/W [1 4 2]', rows };
    };

    /** Adds a last section whose /Prev and /XRefStm both lead to the last of `sections`. */
    const naming = (sections: object[], last: object = LATER) => {
      const [, start] = /startxref\n(\d+)\n%%EOF\n$/.exec(Buffer.from(xrefSectionsPdf({ sections }).bytes).toString('latin1')) ?? [];

      return [...sections, { ...last, xrefStm: Number(start) }];
    };

    const SELF_COUNTED = {
      objects: [
        ['count', 4, '<< /Length 4 0 R >>\nstream\n1\nendstream'],
        ['counted', 2, PAGES.replace('/Count 1', '/Count 4 0 R')],
      ],
      table: { 2: 'counted', 4: 'count' },
    };

    const withPages = (pages: string, rows = {}) => {
      return [
        { objects: [FIRST_OBJECTS[0], ['pages', 2, pages], FIRST_OBJECTS[2]], table: { 1: 'catalogue', 2: 'pages', 3: 'page', ...rows } },
      ];
    };

    const wrongFirst = { objects: FIRST_OBJECTS, table: { ...FIRST_ROWS, 1: 'pages' } };
    const packedCatalogue = (rows: Record<number, string>) => {
      return [
        {
          format: 'stream',
          objects: [
            ['packed', 5, [[1, CATALOGUE]]],
            ['pages', 2, PAGES],
            ['page', 3, page(200)],
          ],
          stream: { id: 8, keys: XREF_KEYS, rows: { 1: 'packed.1', 3: 'page', 5: 'packed', ...rows } },
        },
      ];
    };

    // PDFium's page is 300 wide in the first four files, 210 in the next two and 200 in the last three.
    it.each([
      ['/Prev and /XRefStm name the same table', naming([FIRST, { objects: other.objects, table: { 7: 'other' } }])],
      ['they name a stream whose /Prev leads nowhere', naming([FIRST, { ...other, format: 'stream', prev: 5 }])],
      ['they name a stream whose /Prev is negative', naming([FIRST, { ...other, format: 'stream', prev: -5 }])],
      ['they name a stream after a table with a wrong first entry', naming([wrongFirst, { ...other, format: 'stream' }])],
      ['a later cross-reference stream has no /Size', [FIRST, { ...LATER, format: 'stream', stream: unsized({ 3: 'later' }) }]],
      ['a later /XRefStm without a /Size gives the page', [FIRST, { objects: LATER.objects, stream: unsized({ 3: 'later' }) }]],
      ['a later /XRefStm without a /Size gives another object', [FIRST, { objects: other.objects, stream: unsized({ 7: 'other' }) }]],
      ['they name a stream that leads to a table with every object', naming([FIRST, { ...other, format: 'stream' }], {})],
      ['a later table frees the catalogue', [FIRST, { table: { 1: 'free' } }]],
      ['the /XRefStm of the oldest table leads nowhere', [{ ...FIRST, xrefStm: 41 }]],
      [
        'the /Prev of a later /XRefStm leads to a damaged dictionary',
        [
          FIRST,
          { objects: [['damaged', 4, '<< /Ty e /Page >>']], table: { 4: 'damaged' } },
          { objects: other.objects, stream: { ...other.stream, keys: `${XREF_KEYS} /Prev 4 0 R` } },
        ],
      ],
      ['the /Count of the page tree leads to a stream that gives itself as its /Length', [FIRST, SELF_COUNTED]],
    ])('rebuilds them when %s, and says PDFium may differ', async (_case, sections) => {
      const document = await open(Buffer.concat([bytesOf(JUNK), withLaterPage(xrefSectionsPdf({ sections }).bytes)]));

      expect(document).toMatchObject({ pages: ['3 0'], recovered: true });
      expect(document.xrefFromHeader).toBeUndefined();
      expect(pageBox(document)).toBe('0 0 300 300');
      expect(countNotes(document)).toHaveLength(1);
    });

    it.each([
      ['the /Pages of a packed catalogue leads to another object', packedCatalogue({ 2: 'page' })],
      ['the /Pages of a packed catalogue has no entry', packedCatalogue({})],
      ['a page tree without a /Count leads to no page', withPages(PAGES.replace('/Count 1', ''), { 3: 'pages' })],
      ['a later cross-reference stream has a negative /Prev', [FIRST, { ...other, format: 'stream', prev: -5 }]],
      ['the /XRefStm of a later table leads nowhere', [FIRST, { table: {}, xrefStm: 41 }]],
      ['the first entry of the oldest table is wrong', [wrongFirst]],
    ])('rebuilds them when %s, and says nothing as PDFium does the same', async (_case, sections) => {
      const document = await open(Buffer.concat([bytesOf(JUNK), xrefSectionsPdf({ sections }).bytes]));

      expect(document).toMatchObject({ pages: ['3 0'], recovered: true });
      expect(pageBox(document)).toBe('0 0 200 200');
      expect(countNotes(document)).toEqual([]);
    });

    it('rebuilds them when PDFium counts too many pages to have any, and says PDFium may differ', async () => {
      const boxes = await Promise.all(
        [1, 1_048_574].map(async (count) => {
          const sections = withPages(`<< /Type /Pages /Kids [3 0 R << /Type /Pages /Count ${count} /Kids [3 0 R] >>] >>`);
          const document = await open(Buffer.concat([bytesOf(JUNK), withLaterPage(xrefSectionsPdf({ sections }).bytes)]));

          return [pageBox(document), countNotes(document).length];
        })
      );

      expect(boxes).toEqual([
        ['0 0 200 200', 0],
        ['0 0 300 300', 1],
      ]);
    });

    it('says PDFium may differ when the parser cannot read a later /XRefStm', async () => {
      const { bytes } = xrefSectionsPdf({ sections: [FIRST, { ...LATER, stream: { ...other.stream, rows: { 3: 'later' } } }] });
      const text = Buffer.from(bytes).toString('latin1').replace('/Type /XRef', '/Ty e /XRef');
      const document = await open(withLaterPage(bytesOf(JUNK + text)));

      expect(document.recovered).toBe(true);
      expect(countNotes(document)).toHaveLength(1);
    });

    it.each([
      ['another trailer in an array', '[ trailer << /Size 60 /Root 40 0 R >> ]\n'],
      ['a last trailer PDFium may not read', 'trailer\n<< /Root 40 0 R /A <zz> >>\n'],
    ])('says PDFium may differ when both rebuild a file with %s', async (_case, tail) => {
      const { bytes } = xrefSectionsPdf({ sections: [{ ...wrongFirst, objects: [...FIRST_OBJECTS, ['other', 40, CATALOGUE]] }], tail });
      const document = await open(Buffer.concat([bytesOf(JUNK), bytes]));

      expect(document.recovered).toBe(true);
      expect(countNotes(document)).toHaveLength(1);
    });

    it('takes the count when a cross-reference stream lists the page twice, and says which row PDFium keeps', async () => {
      const stream = { id: 8, keys: XREF_KEYS, rows: { 1: 'catalogue', 2: 'pages', 3: 'page' } };
      const { bytes } = xrefSectionsPdf({ sections: [{ format: 'stream', objects: FIRST_OBJECTS, stream }] });
      const text = Buffer.from(bytes).toString('latin1');

      expect(await open(bytesOf(JUNK + text))).toMatchObject({ xrefFromHeader: true });

      const document = await open(bytesOf(JUNK + text.replace('3 1 8 1]', '3 1 3 1]')));

      expect(document).toMatchObject({ pdfiumRebuild: { unread: { ids: ['3 0'] } }, xrefFromHeader: true });
      expect(countNotes(document)).toHaveLength(0);
    });

    it.each([
      ['a cross-reference stream', { format: 'stream' }, /(\/W \[1 4 2\][^>]*>)>/],
      ['an /XRefStm stream', {}, /(\/W \[1 4 2\][^>]*>)>/],
      ['a trailer', {}, /(\/XRefStm \d+ >)>/],
    ])('says PDFium may differ when %s has a damaged dictionary', async (_case, format, dictionary) => {
      const { bytes } = xrefSectionsPdf({ sections: [FIRST, { ...other, ...format }] });
      const text = Buffer.from(bytes).toString('latin1');

      expect(await open(bytesOf(JUNK + text))).toMatchObject({ xrefFromHeader: true });

      const document = await open(bytesOf(JUNK + text.replace(dictionary, '$1 ')));

      expect(document.xrefFromHeader).toBeUndefined();
      expect(countNotes(document)).toHaveLength(1);
    });

    it.each([
      ['a cross-reference stream with a fourth width', [{ ...other, format: 'stream' }], '/W [1 4 2]', '/W [1 4 2 1]'],
      ['an /XRefStm stream with a fourth width', [other], '/Size 60 /W [1 4 2]', '/Size 9 /W[1 4 2 1]'],
      ['an xref table that starts with xref0', [], 'xref\n0 1\n', 'xref0 1\n '],
      ['a faulty /XRefStm stream whose /Size is a reference', [other], '/Size 60 /W [1 4 2]', '/Size 1 0 R /W[1 4]'],
      ['a cross-reference stream with a stray >', [{ ...other, format: 'stream' }], /(<< \/Length \d+) (?=\/Type \/XRef)/, '$1>'],
      [
        'an older faulty section after a trailer it cannot check',
        [{ ...other, format: 'stream', prev: -5 }, { table: {} }],
        /\/Prev (?=\d+ >>)/,
        '/A <zz> $&',
      ],
    ])('says PDFium may differ for %s', async (_case, newer, original, replacement) => {
      const text = Buffer.from(xrefSectionsPdf({ sections: [FIRST, ...newer] }).bytes).toString('latin1');
      const changed = text.replace(original, replacement);

      expect(changed).not.toBe(text);

      const document = await open(bytesOf(JUNK + changed));

      expect(document.xrefFromHeader).toBeUndefined();
      expect(countNotes(document)).toHaveLength(1);
    });

    describe('when an update frees an object that PDFium still reads, as its free entry has generation 0', () => {
      const update = { table: { 4: 'free' } };
      const withFourth = (body: string, pages = PAGES) => {
        const [section] = withPages(pages, { 4: 'fourth' });

        return { ...section, objects: [...section.objects, ['fourth', 4, body]] };
      };

      it('rebuilds the file when the page tree refers to the object, and says PDFium may differ', async () => {
        const first = withFourth(page(250), '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>');
        const document = await open(Buffer.concat([bytesOf(JUNK), xrefSectionsPdf({ sections: [first, update] }).bytes]));

        expect(document).toMatchObject({ pages: ['3 0', '4 0'], recovered: true });
        expect(countNotes(document)).toHaveLength(1);
      });

      it('keeps the count from the header when nothing refers to the object', async () => {
        const [section] = withPages(PAGES, { 4: 'unused' });
        const first = {
          ...section,
          objects: [section.objects[0], section.objects[1], ['page', 3, page(200).replace(' /Contents 4 0 R', '')], ['unused', 4, '(x)']],
        };
        const document = await open(Buffer.concat([bytesOf(JUNK), xrefSectionsPdf({ sections: [first, update] }).bytes]));

        expect(document).toMatchObject({ pages: ['3 0'], xrefFromHeader: true });
        expect(countNotes(document)).toEqual([]);
      });

      it('rebuilds the file when the object is an object stream with a page in it, and says PDFium may differ', async () => {
        const first = {
          format: 'stream',
          objects: [
            ['catalogue', 1, CATALOGUE],
            ['pages', 2, '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>'],
            ['page', 3, page(200).replace(' /Contents 4 0 R', '')],
            ['packed', 6, [[4, page(250).replace(' /Contents 4 0 R', '')]]],
          ],
          stream: { id: 8, keys: XREF_KEYS, rows: { 1: 'catalogue', 2: 'pages', 3: 'page', 4: 'packed.4', 6: 'packed' } },
        };
        const [kept, document] = [
          await open(Buffer.concat([bytesOf(JUNK), xrefSectionsPdf({ sections: [first] }).bytes])),
          await open(Buffer.concat([bytesOf(JUNK), xrefSectionsPdf({ sections: [first, { table: { 6: 'free' } }] }).bytes])),
        ];

        expect(kept).toMatchObject({ pages: ['3 0', '4 0'], xrefFromHeader: true });
        expect(document).toMatchObject({ pages: ['3 0', '4 0'], recovered: true });
        expect(countNotes(document)).toHaveLength(1);
      });

      it('rebuilds the file when only the trailer refers to the object', async () => {
        const [section] = withPages(PAGES, { 9: 'info' });
        const first = { ...section, objects: [...section.objects, ['info', 9, '<< /Title (Title) >>']] };
        const { bytes } = xrefSectionsPdf({ sections: [first, { table: { 9: 'free' } }] });
        const text = Buffer.from(bytes).toString('latin1');
        const at = text.lastIndexOf('/Root 1 0 R');
        const document = await open(bytesOf(`${JUNK}${text.slice(0, at)}/Info 9 0 R ${text.slice(at)}`));

        expect(document.recovered).toBe(true);
        expect(countNotes(document)).toHaveLength(1);
      });
    });

    it('says PDFium may differ when a cross-reference stream has an /XRefStm, which only the parser reads', async () => {
      const older = [FIRST, { ...other, format: 'stream' }];
      const { offsets } = xrefSectionsPdf({ sections: older });
      const newest = { format: 'stream', stream: { id: 11, keys: XREF_KEYS, rows: {} } };
      const [kept, document] = [
        await open(Buffer.concat([bytesOf(JUNK), xrefSectionsPdf({ sections: [...older, newest] }).bytes])),
        await open(
          Buffer.concat([bytesOf(JUNK), xrefSectionsPdf({ sections: [FIRST, other, { ...newest, xrefStm: offsets['stream 10'] }] }).bytes])
        ),
      ];

      expect(kept).toMatchObject({ xrefFromHeader: true });
      expect(document.recovered).toBe(true);
      expect(countNotes(document)).toHaveLength(1);
    });

    it('says PDFium may differ when an /XRefStm stream has a stray >, so the parser cannot read it', async () => {
      const text = Buffer.from(xrefSectionsPdf({ sections: [FIRST, other] }).bytes).toString('latin1');
      const document = await open(bytesOf(JUNK + text.replace(/(<< \/Length \d+) (?=\/Type \/XRef)/, '$1>')));

      expect(document.recovered).toBe(true);
      expect(countNotes(document)).toHaveLength(1);
    });

    it('says PDFium may differ when it cannot tell whether PDFium finds a page, even with one copy of each object', async () => {
      const [counted] = withPages(PAGES.replace('/Count 1', '/Count 4 0 R'));
      const sections = [{ objects: [...counted.objects, SELF_COUNTED.objects[0]], table: { ...counted.table, 4: 'count' } }];
      const document = await open(Buffer.concat([bytesOf(JUNK), xrefSectionsPdf({ sections }).bytes]));

      expect(document).toMatchObject({ pages: ['3 0'], recovered: true });
      expect(countNotes(document)).toHaveLength(1);
    });

    it('says PDFium may differ when it keeps a catalogue from an object stream with a later copy', async () => {
      const lost = CATALOGUE.replace('2 0 R', '9 0 R');
      const [section] = packedCatalogue({ 2: 'pages' });
      const [, ...rest] = section.objects;
      const { bytes } = xrefSectionsPdf({ sections: [{ ...section, objects: [['packed', 5, [[1, lost]]], ...rest] }] });
      const copy = `1 0 ${CATALOGUE}`;
      const tail = `5 0 obj\n<< /Type /ObjStm /N 1 /First 4 /Length ${copy.length} >>\nstream\n${copy}\nendstream\nendobj\n`;
      const document = await open(Buffer.concat([bytesOf(JUNK), bytes, bytesOf(tail)]));

      expect(document).toMatchObject({ pages: ['3 0'], recovered: true });
      expect(countNotes(document)).toHaveLength(1);
    });

    it('says PDFium may differ when the object stream of the catalogue has a damaged dictionary', async () => {
      const { bytes } = xrefSectionsPdf({ sections: packedCatalogue({ 2: 'pages' }) });
      const text = Buffer.from(bytes)
        .toString('latin1')
        .replace(/(?<=\/Type \/ObjStm [^>]+)>>/, 'x>');
      const [plain, document] = [await open(Buffer.concat([bytesOf(JUNK), bytes])), await open(bytesOf(JUNK + text))];

      expect(plain).toMatchObject({ pages: ['3 0'], xrefFromHeader: true });
      expect(document.xrefFromHeader).toBeUndefined();
      expect(countNotes(document)).toHaveLength(1);
    });

    it('says PDFium may differ when only the inspector rebuilds an object before the header', async () => {
      const { bytes } = xrefSectionsPdf({ sections: [wrongFirst] });
      const document = await open(Buffer.concat([bytesOf('40 0 obj\n42\nendobj\n'), bytes]));

      expect(document.recovered).toBe(true);
      expect(countNotes(document)).toHaveLength(1);
    });

    it('says PDFium may differ when it keeps an object it read before it rebuilds', async () => {
      const lost = {
        objects: [['catalogue', 1, CATALOGUE.replace('2 0 R', '9 0 R')], ...FIRST_OBJECTS.slice(1, 3)],
        table: { 1: 'catalogue', 2: 'pages', 3: 'page' },
      };
      const { bytes } = xrefSectionsPdf({ sections: [lost], tail: `1 0 obj\n${CATALOGUE}\nendobj\n` });
      const document = await open(Buffer.concat([bytesOf(JUNK), bytes]));

      expect(document).toMatchObject({ pages: ['3 0'], recovered: true });
      expect(countNotes(document)).toHaveLength(1);
    });

    it('says PDFium may differ when the section has no /W', async () => {
      const text = Buffer.from(xrefStreamPdf(OBJECTS, new Map()).bytes).toString('latin1').replace('/W [', '/X [');
      const document = await open(withLaterPage(bytesOf(`${JUNK}40 0 obj\n42\nendobj\n${text}`)));

      expect(document.recovered).toBe(true);
      expect(countNotes(document)).toHaveLength(1);
    });

    it('says PDFium may differ when the parser cannot read the section', async () => {
      const text = Buffer.from(xrefStreamPdf(OBJECTS, new Map()).bytes)
        .toString('latin1')
        .replace(/\/Type \/XRef/, '/Ty e /XRef');
      const document = await open(bytesOf(JUNK + text));

      expect(document.recovered).toBe(true);
      expect(countNotes(document)).toHaveLength(1);
    });

    it.each([
      ['no object', '20'],
      ['a dictionary', undefined],
    ])('says nothing when it leads to %s', async (_case, offset) => {
      const plain = Buffer.from(classicPdf(OBJECTS).bytes).toString('latin1');
      const text = plain.replace(/(?<=startxref\n)\d+/, offset ?? String(plain.indexOf('1 0 obj')));
      const document = await open(bytesOf(JUNK + text));

      expect(document.recovered).toBe(true);
      expect(countNotes(document)).toEqual([]);
    });

    it('keeps the count when a newer stream gives the first entry PDFium checks', async () => {
      const sections = [
        { objects: FIRST_OBJECTS, table: { 2: 'catalogue' } },
        { format: 'stream', stream: { id: 8, keys: XREF_KEYS, rows: { 1: 'catalogue', 2: 'pages', 3: 'page' } } },
      ];
      const document = await open(Buffer.concat([bytesOf(JUNK), withLaterPage(xrefSectionsPdf({ sections }).bytes)]));

      expect(document).toMatchObject({ recovered: false, xrefFromHeader: true });
      expect(pageBox(document)).toBe('0 0 200 200');
    });
  });

  it('forgets the count when it opens another file', async () => {
    const inspector = new PdfInspector();
    const { bytes } = minimalPdf();

    expect(await inspector.open(new Uint8Array(Buffer.concat([bytesOf(JUNK), bytes])))).toMatchObject({ xrefFromHeader: true });
    const document = await inspector.open(bytes);

    expect(document.xrefFromHeader).toBeUndefined();

    for (const { id, provenance } of document.objects) {
      expect(provenance.type === 'file' && Buffer.from(bytes).toString('latin1', provenance.range.start)).toMatch(new RegExp(`^${id} obj`));
    }
  });
});

/** Two tables 1,000 bytes apart, so startxref leads to one from the start of the file and to the other from the header. */
const twoTables = ({ inFile, inHeader }: Record<'inFile' | 'inHeader', 'all' | 'catalogue' | 'none'>) => {
  const before = 'x'.repeat(1000);
  let text = `${before}%PDF-1.7\n`;
  const lay = (size: number) => {
    return [CATALOGUE, PAGES, page(size)].map((body, index) => {
      const offset = text.length;

      text += `${index + 1} 0 obj\n${body}\nendobj\n`;

      return offset;
    });
  };

  const table = (offsets: number[], used: 'all' | 'catalogue' | 'none') => {
    const rows = offsets.map((offset, index) => {
      return `${String(used === 'all' || (used === 'catalogue' && index === 0) ? offset : 5).padStart(10, '0')} 00000 n \n`;
    });

    return `xref\n0 4\n0000000000 65535 f \n${rows.join('')}trailer\n<< /Size 4 /Root 1 0 R >>\n`;
  };

  const [first, second] = [lay(200), lay(250)];
  const start = text.length;

  text += table(first, inFile).padEnd(1000);
  text += table(
    second.map((offset) => {
      return offset - 1000;
    }),
    inHeader
  );

  return bytesOf(`${text}startxref\n${start}\n%%EOF\n`);
};

describe('a file whose startxref leads to a section by both counts', () => {
  it.each([
    ['both lead to every object', { inFile: 'all', inHeader: 'all' }, '0 0 250 250', true],
    ['only the header count leads to objects', { inFile: 'none', inHeader: 'all' }, '0 0 250 250', true],
  ] as const)('counts from the header when %s', async (_case, tables, box, xrefFromHeader) => {
    const document = await open(twoTables(tables));

    expect(document).toMatchObject({ recovered: false, xrefFromHeader });
    expect(pageBox(document)).toBe(box);
    expect(document.warnings.join('\n')).not.toContain('Cross-reference offsets:');
  });

  it.each([
    ['no object', 'none'],
    ['a catalogue without pages', 'catalogue'],
  ] as const)('counts from the start of the file when the header count leads to %s, and says PDFium differs', async (_case, inHeader) => {
    const document = await open(twoTables({ inFile: 'all', inHeader }));

    expect(document.recovered).toBe(false);
    expect(document.xrefFromHeader).toBeUndefined();
    expect(pageBox(document)).toBe('0 0 200 200');
    expect(countNotes(document)).toEqual([expect.stringContaining('so it counts from the start of the file.')]);
  });
});
